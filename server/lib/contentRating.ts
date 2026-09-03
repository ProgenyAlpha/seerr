import TheMovieDb from '@server/api/themoviedb';
import type {
  TmdbMovieDetails,
  TmdbTvDetails,
} from '@server/api/themoviedb/interfaces';
import {
  MOVIE_RATINGS,
  RATING_COUNTRY,
  TV_RATINGS,
  UNRATED_VALUES,
  shouldFilterMovie,
  shouldFilterTv,
  type UserContentRatingLimits,
} from '@server/constants/contentRatings';
import type { User } from '@server/entity/User';
import { Permission } from '@server/lib/permissions';

export const CONTENT_RESTRICTED_MESSAGE =
  'This content is restricted by parental controls.';

export function getUserContentRatingLimits(
  user?: User
): UserContentRatingLimits | undefined {
  if (!user || user.id === 1 || user.hasPermission(Permission.MANAGE_USERS)) {
    return undefined;
  }

  const maxMovieRating = user.settings?.maxMovieRating ?? undefined;
  const maxTvRating = user.settings?.maxTvRating ?? undefined;
  const blockUnrated = user.settings?.blockUnrated ?? false;

  if (!maxMovieRating && !maxTvRating && !blockUnrated) {
    return undefined;
  }

  return { maxMovieRating, maxTvRating, blockUnrated };
}

const mostRestrictive = (ratings: readonly string[], certs?: string[]) =>
  certs?.reduce<string | undefined>(
    (worst, cert) =>
      worst === undefined || ratings.indexOf(cert) > ratings.indexOf(worst)
        ? cert
        : worst,
    undefined
  );

// Most restrictive US certification. Unrated releases are ignored, so an
// unrated cut doesn't override the theatrical rating.
export function getMovieCertification(
  details: Pick<TmdbMovieDetails, 'release_dates'>
): string | undefined {
  return mostRestrictive(
    MOVIE_RATINGS,
    details.release_dates?.results
      .filter((r) => r.iso_3166_1 === RATING_COUNTRY)
      .flatMap((r) => r.release_dates.map((rd) => rd.certification))
      .filter((cert) => !UNRATED_VALUES.includes(cert))
  );
}

// A show can carry multiple US ratings (e.g. different seasons or networks);
// the most restrictive one wins.
export function getTvCertification(
  details: Pick<TmdbTvDetails, 'content_ratings'>
): string | undefined {
  return mostRestrictive(
    TV_RATINGS,
    details.content_ratings?.results
      .filter((r) => r.iso_3166_1 === RATING_COUNTRY)
      .map((r) => r.rating)
      .filter((rating) => rating && !UNRATED_VALUES.includes(rating))
  );
}

export function isMovieRestricted(
  user: User | undefined,
  details: Pick<TmdbMovieDetails, 'release_dates' | 'adult'>
): boolean {
  const limits = getUserContentRatingLimits(user);
  return (
    !!limits &&
    (details.adult ||
      shouldFilterMovie(
        getMovieCertification(details),
        limits.maxMovieRating,
        limits.blockUnrated
      ))
  );
}

export function isTvRestricted(
  user: User | undefined,
  details: Pick<TmdbTvDetails, 'content_ratings'>
): boolean {
  const limits = getUserContentRatingLimits(user);
  return (
    !!limits &&
    shouldFilterTv(
      getTvCertification(details),
      limits.maxTvRating,
      limits.blockUnrated
    )
  );
}

// One instance so every lookup shares the rate limiter.
let lookupTmdb: TheMovieDb | undefined;

async function filterList<T extends { id: number }>(
  items: T[],
  maxRating: string | undefined,
  blockUnrated: boolean | undefined,
  getCert: (id: number, tmdb: TheMovieDb) => Promise<string | undefined>,
  shouldFilter: typeof shouldFilterMovie
): Promise<T[]> {
  if (!maxRating && !blockUnrated) return items;

  const tmdb = (lookupTmdb ??= new TheMovieDb());
  const settled = await Promise.allSettled(
    items.map(async (item) => ({ item, cert: await getCert(item.id, tmdb) }))
  );

  // Drop the item if its lookup failed.
  return settled.flatMap((outcome) =>
    outcome.status === 'fulfilled' &&
    !shouldFilter(outcome.value.cert, maxRating, blockUnrated)
      ? [outcome.value.item]
      : []
  );
}

export function filterMoviesByRating<T extends { id: number }>(
  items: T[],
  limits: UserContentRatingLimits | undefined
): Promise<T[]> {
  return filterList(
    items,
    limits?.maxMovieRating,
    limits?.blockUnrated,
    async (id, tmdb) =>
      getMovieCertification({
        release_dates: await tmdb.getMovieReleaseDates({ movieId: id }),
      }),
    shouldFilterMovie
  );
}

export function filterTvByRating<T extends { id: number }>(
  items: T[],
  limits: UserContentRatingLimits | undefined
): Promise<T[]> {
  return filterList(
    items,
    limits?.maxTvRating,
    limits?.blockUnrated,
    async (id, tmdb) =>
      getTvCertification({
        content_ratings: await tmdb.getTvContentRatings({ tvId: id }),
      }),
    shouldFilterTv
  );
}

function mediaTypeOf(item: unknown): string | undefined {
  const record = item as { media_type?: string; mediaType?: string };
  return record.media_type ?? record.mediaType;
}

// People pass through; anything that isn't a movie, show or person is dropped.
export async function filterMixedResults<T extends { id: number }>(
  items: T[],
  limits: UserContentRatingLimits | undefined
): Promise<T[]> {
  if (!limits) return items;

  const movies = items.filter((item) => mediaTypeOf(item) === 'movie');
  const tv = items.filter((item) => mediaTypeOf(item) === 'tv');

  const [allowedMovies, allowedTv] = await Promise.all([
    filterMoviesByRating(movies, limits),
    filterTvByRating(tv, limits),
  ]);
  const allowed = new Set<T>([...allowedMovies, ...allowedTv]);

  return items.flatMap((item) =>
    mediaTypeOf(item) === 'person'
      ? [{ ...item, known_for: [] }]
      : allowed.has(item)
        ? [item]
        : []
  );
}

const COALESCE_FACTOR = 2;

interface TmdbPage<T> {
  page: number;
  total_pages: number;
  total_results: number;
  results: T[];
}

// Search and trending have no TMDB certification filter, so filtered pages
// come up short. Page N is built from upstream pages (N-1)*k+1 to N*k.
// total_results is left as TMDB reports it.
export async function coalescePages<T>(
  clientPage: number,
  fetchPage: (page: number) => Promise<TmdbPage<T>>,
  filterResults: (results: T[]) => Promise<T[]>
): Promise<TmdbPage<T>> {
  const first = (clientPage - 1) * COALESCE_FACTOR + 1;
  const firstData = await fetchPage(first);
  const last = Math.min(clientPage * COALESCE_FACTOR, firstData.total_pages);
  const rest = await Promise.all(
    Array.from({ length: last - first }, (_, i) => fetchPage(first + 1 + i))
  );

  return {
    page: clientPage,
    total_pages: Math.ceil(firstData.total_pages / COALESCE_FACTOR),
    total_results: firstData.total_results,
    results: await filterResults(
      [firstData, ...rest].flatMap((d) => d.results)
    ),
  };
}
