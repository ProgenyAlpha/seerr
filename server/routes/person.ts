import TheMovieDb from '@server/api/themoviedb';
import type { TmdbPersonCredit } from '@server/api/themoviedb/interfaces';
import Media from '@server/entity/Media';
import {
  filterMixedResults,
  getUserContentRatingLimits,
} from '@server/lib/contentRating';
import logger from '@server/logger';
import {
  mapCastCredits,
  mapCrewCredits,
  mapPersonDetails,
} from '@server/models/Person';
import { Router } from 'express';
import { sortBy, uniqBy } from 'lodash';

const personRoutes = Router();

personRoutes.get('/:id', async (req, res, next) => {
  const tmdb = new TheMovieDb();

  try {
    const person = await tmdb.getPerson({
      personId: Number(req.params.id),
      language: (req.query.language as string) ?? req.locale,
    });
    return res.status(200).json(mapPersonDetails(person));
  } catch (e) {
    logger.debug('Something went wrong retrieving person', {
      label: 'API',
      errorMessage: e.message,
      personId: req.params.id,
    });
    return next({
      status: 500,
      message: 'Unable to retrieve person.',
    });
  }
});

personRoutes.get('/:id/combined_credits', async (req, res, next) => {
  const tmdb = new TheMovieDb();

  try {
    const combinedCredits = await tmdb.getPersonCombinedCredits({
      personId: Number(req.params.id),
      language: (req.query.language as string) ?? req.locale,
    });

    const limits = getUserContentRatingLimits(req.user);
    if (limits) {
      const { cast, crew } = combinedCredits;
      const key = (c: TmdbPersonCredit) => `${c.media_type}-${c.id}`;
      const top = sortBy(uniqBy([...cast, ...crew], key), (c) => -c.vote_count);
      const allowed = new Set(
        (await filterMixedResults(top.slice(0, 100), limits)).map(key)
      );
      combinedCredits.cast = cast.filter((c) => allowed.has(key(c)));
      combinedCredits.crew = crew.filter((c) => allowed.has(key(c)));
    }

    const castMedia = await Media.getRelatedMedia(
      req.user,
      combinedCredits.cast
        .filter((result) => result.media_type)
        .map((result) => ({
          tmdbId: result.id,
          mediaType: result.media_type!,
        }))
    );

    const crewMedia = await Media.getRelatedMedia(
      req.user,
      combinedCredits.crew
        .filter((result) => result.media_type)
        .map((result) => ({
          tmdbId: result.id,
          mediaType: result.media_type!,
        }))
    );

    return res.status(200).json({
      cast: combinedCredits.cast
        .map((result) =>
          mapCastCredits(
            result,
            castMedia.find(
              (med) =>
                med.tmdbId === result.id && med.mediaType === result.media_type
            )
          )
        )
        .filter((item) => !item.adult && item.character !== 'Thanks'),
      crew: combinedCredits.crew
        .map((result) =>
          mapCrewCredits(
            result,
            crewMedia.find(
              (med) =>
                med.tmdbId === result.id && med.mediaType === result.media_type
            )
          )
        )
        .filter((item) => !item.adult && item.job !== 'Thanks'),
      id: combinedCredits.id,
    });
  } catch (e) {
    logger.debug('Something went wrong retrieving combined credits', {
      label: 'API',
      errorMessage: e.message,
      personId: req.params.id,
    });
    return next({
      status: 500,
      message: 'Unable to retrieve combined credits.',
    });
  }
});

export default personRoutes;
