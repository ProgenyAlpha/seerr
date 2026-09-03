import Modal from '@app/components/Common/Modal';
import PermissionEdit from '@app/components/PermissionEdit';
import { messages as parentalMessages } from '@app/components/UserProfile/UserSettings/UserParentalControlsSettings';
import useToasts from '@app/hooks/useToasts';
import type { User } from '@app/hooks/useUser';
import { Permission, useUser } from '@app/hooks/useUser';
import globalMessages from '@app/i18n/globalMessages';
import defineMessages from '@app/utils/defineMessages';
import { MOVIE_RATINGS, TV_RATINGS } from '@server/constants/contentRatings';
import type { UserSettingsParentalControlsResponse } from '@server/interfaces/api/userSettingsInterfaces';
import { hasPermission } from '@server/lib/permissions';
import type { AxiosResponse } from 'axios';
import axios from 'axios';
import { useCallback, useEffect, useRef, useState } from 'react';
import { useIntl } from 'react-intl';

interface BulkEditProps {
  selectedUserIds: number[];
  users?: User[];
  onCancel?: () => void;
  onComplete?: (updatedUsers: User[]) => void;
  onSaving?: (isSaving: boolean) => void;
}

const messages = defineMessages('components.UserList', {
  userssaved: 'Users saved successfully!',
  userfail: 'Something went wrong while saving users.',
  edituser: 'Edit Users',
  variesacrossusers: 'Varies across selected users',
});

type ParentalControlField = 'maxMovieRating' | 'maxTvRating' | 'blockUnrated';

function commonValue<T>(values: T[]): T | undefined {
  const first = values[0];
  return values.every((v) => v === first) ? first : undefined;
}

const BulkEditModal = ({
  selectedUserIds,
  users,
  onCancel,
  onComplete,
  onSaving,
}: BulkEditProps) => {
  const { user: currentUser } = useUser();
  const intl = useIntl();
  const { addToast } = useToasts();
  const [currentPermission, setCurrentPermission] = useState(0);
  const [permissionsTouched, setPermissionsTouched] = useState(false);
  const [isSaving, setIsSaving] = useState(false);

  const [currentMaxMovieRating, setCurrentMaxMovieRating] = useState('');
  const [currentMaxTvRating, setCurrentMaxTvRating] = useState('');
  const [currentBlockUnrated, setCurrentBlockUnrated] = useState(false);

  const [mixedMovieRating, setMixedMovieRating] = useState(false);
  const [mixedTvRating, setMixedTvRating] = useState(false);
  const [mixedBlockUnrated, setMixedBlockUnrated] = useState(false);

  const [touchedFields, setTouchedFields] = useState<Set<ParentalControlField>>(
    new Set()
  );

  const [isLoadingParentalControls, setIsLoadingParentalControls] =
    useState(true);

  const blockUnratedRef = useRef<HTMLInputElement>(null);

  const markTouched = (field: ParentalControlField) =>
    setTouchedFields((prev) => new Set(prev).add(field));

  useEffect(() => {
    if (onSaving) {
      onSaving(isSaving);
    }
  }, [isSaving, onSaving]);

  const fetchParentalControls = useCallback(async () => {
    if (!selectedUserIds.length) {
      setIsLoadingParentalControls(false);
      return;
    }

    setIsLoadingParentalControls(true);
    setMixedMovieRating(false);
    setMixedTvRating(false);
    setMixedBlockUnrated(false);
    setTouchedFields(new Set());

    const results = await Promise.allSettled(
      selectedUserIds.map((id) =>
        axios.get<UserSettingsParentalControlsResponse>(
          `/api/v1/user/${id}/settings/parental-controls`
        )
      )
    );

    const settings = results
      .filter(
        (
          r
        ): r is PromiseFulfilledResult<
          AxiosResponse<UserSettingsParentalControlsResponse>
        > => r.status === 'fulfilled'
      )
      .map((r) => r.value.data);

    setIsLoadingParentalControls(false);
    if (settings.length === 0) return;

    const commonMovie = commonValue(
      settings.map((s) => s.maxMovieRating ?? '')
    );
    const commonTv = commonValue(settings.map((s) => s.maxTvRating ?? ''));
    const commonUnrated = commonValue(settings.map((s) => s.blockUnrated));

    setMixedMovieRating(commonMovie === undefined);
    setMixedTvRating(commonTv === undefined);
    setMixedBlockUnrated(commonUnrated === undefined);
    setCurrentMaxMovieRating(commonMovie ?? '');
    setCurrentMaxTvRating(commonTv ?? '');
    setCurrentBlockUnrated(commonUnrated ?? false);
  }, [selectedUserIds]);

  useEffect(() => {
    fetchParentalControls();
  }, [fetchParentalControls]);

  useEffect(() => {
    if (blockUnratedRef.current) {
      blockUnratedRef.current.indeterminate =
        mixedBlockUnrated && !touchedFields.has('blockUnrated');
    }
  }, [mixedBlockUnrated, touchedFields]);

  const updateUsers = async () => {
    try {
      setIsSaving(true);
      const { data: updated } = await axios.put<User[]>(`/api/v1/user`, {
        ids: selectedUserIds,
        ...(permissionsTouched ? { permissions: currentPermission } : {}),
        ...(touchedFields.has('maxMovieRating')
          ? { maxMovieRating: currentMaxMovieRating }
          : {}),
        ...(touchedFields.has('maxTvRating')
          ? { maxTvRating: currentMaxTvRating }
          : {}),
        ...(touchedFields.has('blockUnrated')
          ? { blockUnrated: currentBlockUnrated }
          : {}),
      });
      if (onComplete) {
        onComplete(updated);
      }
      addToast(intl.formatMessage(messages.userssaved), {
        appearance: 'success',
        autoDismiss: true,
      });
    } catch {
      addToast(intl.formatMessage(messages.userfail), {
        appearance: 'error',
        autoDismiss: true,
      });
    } finally {
      setIsSaving(false);
    }
  };

  useEffect(() => {
    if (users) {
      const selectedUsers = users.filter((u) => selectedUserIds.includes(u.id));
      const { permissions: allPermissionsEqual } = selectedUsers.reduce(
        ({ permissions: aPerms }, { permissions: bPerms }) => {
          return {
            permissions:
              aPerms === bPerms || hasPermission(Permission.ADMIN, aPerms)
                ? aPerms
                : NaN,
          };
        },
        { permissions: selectedUsers[0].permissions }
      );
      if (allPermissionsEqual) {
        setCurrentPermission(allPermissionsEqual);
      }
    }
  }, [users, selectedUserIds]);

  const showMixedMovieHint =
    mixedMovieRating && !touchedFields.has('maxMovieRating');
  const showMixedTvHint = mixedTvRating && !touchedFields.has('maxTvRating');
  const showMixedUnratedHint =
    mixedBlockUnrated && !touchedFields.has('blockUnrated');

  return (
    <Modal
      title={intl.formatMessage(messages.edituser)}
      onOk={() => {
        updateUsers();
      }}
      okDisabled={isSaving}
      okText={intl.formatMessage(globalMessages.save)}
      onCancel={onCancel}
    >
      <div className="mb-6">
        <PermissionEdit
          actingUser={currentUser}
          currentPermission={currentPermission}
          onUpdate={(newPermission) => {
            setCurrentPermission(newPermission);
            setPermissionsTouched(true);
          }}
        />
      </div>
      <div className="mb-6">
        <h3 className="heading">
          {intl.formatMessage(parentalMessages.parentalcontrols)}
          {isLoadingParentalControls && (
            <span className="ml-2 text-xs font-normal text-gray-400">
              {intl.formatMessage(globalMessages.loading)}
            </span>
          )}
        </h3>
        <div className="form-row">
          <label htmlFor="maxMovieRating" className="text-label">
            {intl.formatMessage(parentalMessages.maxmovierating)}
          </label>
          <div className="form-input-area">
            <div className="form-input-field">
              <select
                id="maxMovieRating"
                disabled={isLoadingParentalControls}
                value={showMixedMovieHint ? '__mixed__' : currentMaxMovieRating}
                onChange={(e) => {
                  markTouched('maxMovieRating');
                  setCurrentMaxMovieRating(e.target.value);
                }}
              >
                {showMixedMovieHint && (
                  <option value="__mixed__" disabled>
                    {intl.formatMessage(messages.variesacrossusers)}
                  </option>
                )}
                <option value="">
                  {intl.formatMessage(parentalMessages.norestriction)}
                </option>
                {MOVIE_RATINGS.map((rating) => (
                  <option key={rating} value={rating}>
                    {rating}
                  </option>
                ))}
              </select>
            </div>
          </div>
        </div>
        <div className="form-row">
          <label htmlFor="maxTvRating" className="text-label">
            {intl.formatMessage(parentalMessages.maxtvrating)}
          </label>
          <div className="form-input-area">
            <div className="form-input-field">
              <select
                id="maxTvRating"
                disabled={isLoadingParentalControls}
                value={showMixedTvHint ? '__mixed__' : currentMaxTvRating}
                onChange={(e) => {
                  markTouched('maxTvRating');
                  setCurrentMaxTvRating(e.target.value);
                }}
              >
                {showMixedTvHint && (
                  <option value="__mixed__" disabled>
                    {intl.formatMessage(messages.variesacrossusers)}
                  </option>
                )}
                <option value="">
                  {intl.formatMessage(parentalMessages.norestriction)}
                </option>
                {TV_RATINGS.map((rating) => (
                  <option key={rating} value={rating}>
                    {rating}
                  </option>
                ))}
              </select>
            </div>
          </div>
        </div>
        <div className="form-row">
          <label htmlFor="blockUnrated" className="checkbox-label">
            {intl.formatMessage(parentalMessages.blockunrated)}
          </label>
          <div className="form-input-area flex items-center gap-2">
            <input
              type="checkbox"
              id="blockUnrated"
              ref={blockUnratedRef}
              disabled={isLoadingParentalControls}
              checked={currentBlockUnrated}
              onChange={(e) => {
                markTouched('blockUnrated');
                setCurrentBlockUnrated(e.target.checked);
              }}
            />
            {showMixedUnratedHint && (
              <span className="text-xs text-gray-400">
                {intl.formatMessage(messages.variesacrossusers)}
              </span>
            )}
          </div>
        </div>
      </div>
    </Modal>
  );
};

export default BulkEditModal;
