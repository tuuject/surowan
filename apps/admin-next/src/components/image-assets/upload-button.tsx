import { useMutation, useQueryClient } from '@tanstack/react-query';
import { Button } from '@tuuject/koi-react/button';
import { css } from '@tuuject/koi-react/styled-system/css';
import { useRef } from 'react';
import { useTranslation } from 'react-i18next';
import { uploadImageAsset } from '@/lib/api/images.ts';
import { errorMessage } from '@/lib/errors';
import { toast } from '@/lib/toast.ts';

/** Uploads one picture to the library. `onUploaded` is skipped when the button is gone by then. */
export function UploadImageButton({ onUploaded }: { readonly onUploaded: () => void }) {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const fileInput = useRef<HTMLInputElement>(null);

  const upload = useMutation({
    mutationFn: async (file: File) => {
      const buffer = await file.arrayBuffer();
      let binary = '';
      const bytes = new Uint8Array(buffer);
      for (const byte of bytes) {
        binary += String.fromCharCode(byte);
      }
      const base64 = btoa(binary);
      const mime = file.type === 'image/jpeg' ? 'image/jpeg' : file.type === 'image/webp' ? 'image/webp' : 'image/png';
      return uploadImageAsset({ name: file.name, base64, mime });
    },
    onSuccess: () => {
      toast.success(t('image.assets.uploadedToast'));
      queryClient.invalidateQueries({ queryKey: ['image-assets'] });
    },
    onError: (error) => {
      toast.error(errorMessage(error));
    },
  });

  return (
    <>
      <input
        ref={fileInput}
        type="file"
        accept="image/png,image/jpeg,image/webp"
        className={css({ display: 'none' })}
        onChange={(event) => {
          const file = event.target.files?.[0];
          if (file !== undefined) {
            upload.mutate(file, { onSuccess: onUploaded });
            event.target.value = '';
          }
        }}
      />
      <Button
        variant="outline"
        color="secondary"
        onClick={() => fileInput.current?.click()}
        disabled={upload.isPending}
      >
        {upload.isPending ? t('common.uploading') : t('image.assets.uploadImage')}
      </Button>
    </>
  );
}
