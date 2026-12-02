import { useMutation } from '@tanstack/react-query';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { uploadPlaygroundAsset } from '@/lib/api/playground.ts';
import { errorMessage } from '@/lib/errors';
import { toast } from '@/lib/toast.ts';
import { SUPPORTED_IMAGE_TYPES } from './shared.tsx';

/** The server's room picture limit; a larger file is refused before it is read. */
const MAX_UPLOAD_BYTES = 10 * 1024 * 1024;
const MAX_ATTACHMENTS = 4;

/**
 * Composer attachments. A batch is one mutation, so every preview lands before
 * Send re-enables; identical content collapses to one asset id.
 */
export function useAttachments(roomId: string): {
  readonly attachments: readonly string[];
  readonly uploading: boolean;
  readonly attach: (files: readonly File[], locked: boolean) => void;
  readonly remove: (assetId: string) => void;
  readonly clear: () => void;
} {
  const { t } = useTranslation();
  const [attachments, setAttachments] = useState<readonly string[]>([]);

  const upload = useMutation({
    mutationFn: async (files: readonly File[]) => {
      const assetIds: string[] = [];
      let failure: unknown = null;
      for (const file of files) {
        try {
          const buffer = await file.arrayBuffer();
          let binary = '';
          for (const byte of new Uint8Array(buffer)) {
            binary += String.fromCharCode(byte);
          }
          const result = await uploadPlaygroundAsset(roomId, {
            content_base64: btoa(binary),
            mime: file.type,
            name: file.name,
          });
          assetIds.push(result.asset_id);
        } catch (error) {
          failure ??= error;
        }
      }
      return { assetIds: [...new Set(assetIds)], failure };
    },
    onSuccess: ({ assetIds, failure }) => {
      setAttachments((current) => {
        const next = [...current];
        for (const assetId of assetIds) {
          if (!next.includes(assetId) && next.length < MAX_ATTACHMENTS) {
            next.push(assetId);
          }
        }
        return next;
      });
      if (failure !== null) {
        toast.error(`${t('playground.composer.uploadFailed')}: ${errorMessage(failure)}`);
      }
    },
    onError: (error) => toast.error(`${t('playground.composer.uploadFailed')}: ${errorMessage(error)}`),
  });

  const attach = (files: readonly File[], locked: boolean): void => {
    if (locked || upload.isPending) {
      return;
    }
    const supported = files.filter((file) => (SUPPORTED_IMAGE_TYPES as readonly string[]).includes(file.type));
    const slots = Math.max(0, MAX_ATTACHMENTS - attachments.length);
    if (supported.length > slots) {
      toast.error(t('playground.errors.uploadLimit'));
    }
    let tooLarge = false;
    const accepted = supported.slice(0, slots).filter((file) => {
      if (file.size > MAX_UPLOAD_BYTES) {
        tooLarge = true;
        return false;
      }
      return true;
    });
    if (tooLarge) {
      toast.error(t('playground.errors.uploadTooLarge'));
    }
    if (accepted.length > 0) {
      upload.mutate(accepted);
    }
  };

  return {
    attachments,
    uploading: upload.isPending,
    attach,
    remove: (assetId) => setAttachments((current) => current.filter((entry) => entry !== assetId)),
    clear: () => setAttachments([]),
  };
}
