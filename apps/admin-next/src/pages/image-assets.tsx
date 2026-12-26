import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Alert } from '@tuuject/koi-react/alert';
import { Badge } from '@tuuject/koi-react/badge';
import { Button } from '@tuuject/koi-react/button';
import { css } from '@tuuject/koi-react/styled-system/css';
import { useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import {
  type ColumnSpec,
  ConfirmDialog,
  ListFooter,
  ListPageHeader,
  ListToolbar,
  RowActions,
  TableShell,
  TimeText,
  useOffsetPagination,
} from '@/components/business';
import { AssetEditDialog } from '@/components/image-assets/asset-edit-dialog.tsx';
import { PromptCreateDialog, PromptEditDialog } from '@/components/image-assets/prompt-dialogs.tsx';
import { GalleryImage, ImageGrid } from '@/components/image-gallery/grid.tsx';
import { SourceFilter, type SourceFilterValue, useSourceLabels } from '@/components/image-gallery/source-filter.tsx';
import { ImageThumbnail } from '@/components/image-gallery/thumbnail.tsx';
import { GalleryViewSwitch, useGalleryView } from '@/components/image-gallery/view-switch.tsx';
import { AppLink } from '@/components/router-links';
import { useMediaQuery } from '@/hooks/use-media-query';
import type { ImageAssetInfo, ImagePromptAsset } from '@/lib/api/images.ts';
import {
  archiveImageAsset,
  archiveImagePrompt,
  getImageStatus,
  listImageAssets,
  listImagePrompts,
  uploadImageAsset as uploadAsset,
} from '@/lib/api/images.ts';
import { errorMessage } from '@/lib/errors';
import { toast } from '@/lib/toast.ts';

/** Asset management: prompt templates and reference images, with upload and archive. */

type AssetTarget = { readonly kind: 'prompt' | 'image'; readonly id: string; readonly name: string };

function AgentVisibilityBadge({ visible }: { readonly visible: boolean }) {
  const { t } = useTranslation();
  return (
    <Badge tone={visible ? 'primary' : 'neutral'}>
      {t(visible ? 'image.assets.visibilityUsable' : 'image.assets.visibilityPrivate')}
    </Badge>
  );
}

export default function ImageAssetsPage() {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const [tab, setTab] = useState<'prompts' | 'images'>('prompts');
  const [source, setSource] = useState<SourceFilterValue>('');
  const sourceLabels = useSourceLabels();
  const [creating, setCreating] = useState(false);
  const [editingPrompt, setEditingPrompt] = useState<ImagePromptAsset | null>(null);
  const [editing, setEditing] = useState<ImageAssetInfo | null>(null);
  const [archiving, setArchiving] = useState<AssetTarget | null>(null);
  const fileInput = useRef<HTMLInputElement>(null);

  const promptPagination = useOffsetPagination('prompts');
  const assetPagination = useOffsetPagination(`images:${source}`);
  const { view, changeView } = useGalleryView('image-assets');
  // Keep the prompt name, sharing state and actions at hand on phones.
  const compact = !useMediaQuery('(min-width: 768px)');
  const status = useQuery({ queryKey: ['image-status'], queryFn: getImageStatus, staleTime: 10_000 });
  const prompts = useQuery({
    queryKey: ['image-assets', 'prompts', promptPagination.pageSize, promptPagination.offset],
    queryFn: () => listImagePrompts({ limit: promptPagination.pageSize, offset: promptPagination.offset }),
    placeholderData: (previous) => previous,
  });
  const assets = useQuery({
    queryKey: ['image-assets', 'images', source, assetPagination.pageSize, assetPagination.offset],
    queryFn: () =>
      listImageAssets({
        sources: source === '' ? [] : [source],
        limit: assetPagination.pageSize,
        offset: assetPagination.offset,
      }),
    placeholderData: (previous) => previous,
  });
  const emptyImages = t(source === '' ? 'image.assets.emptyImages' : 'image.gallery.noMatches');
  const promptPageCount = promptPagination.pageCount(prompts.data?.total);
  const assetPageCount = assetPagination.pageCount(assets.data?.total);
  if (prompts.data !== undefined && !prompts.isPlaceholderData && promptPagination.page > promptPageCount) {
    promptPagination.onPageChange(promptPageCount);
  }
  if (assets.data !== undefined && !assets.isPlaceholderData && assetPagination.page > assetPageCount) {
    assetPagination.onPageChange(assetPageCount);
  }

  const archive = useMutation({
    mutationFn: async () => {
      if (archiving === null) {
        return;
      }
      return archiving.kind === 'prompt' ? archiveImagePrompt(archiving.id) : archiveImageAsset(archiving.id);
    },
    onSuccess: () => {
      toast.success(t('image.assets.archivedToast'));
      setArchiving(null);
      queryClient.invalidateQueries({ queryKey: ['image-assets'] });
      queryClient.invalidateQueries({ queryKey: ['image-asset'] });
      queryClient.invalidateQueries({ queryKey: ['image-prompts-picker'] });
    },
    onError: (error) => {
      toast.error(errorMessage(error));
    },
  });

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
      return uploadAsset({ name: file.name, base64, mime });
    },
    onSuccess: () => {
      toast.success(t('image.assets.uploadedToast'));
      // A filter on another source would hide the picture that was just uploaded.
      setSource((current) => (current === 'upload' ? current : ''));
      queryClient.invalidateQueries({ queryKey: ['image-assets'] });
    },
    onError: (error) => {
      toast.error(errorMessage(error));
    },
  });

  function imageActions(row: ImageAssetInfo, size: 'sm' | 'md') {
    return (
      <>
        <Button size={size} variant="ghost" color="secondary" onClick={() => setEditing(row)}>
          {t('image.assets.edit')}
        </Button>
        <Button
          size={size}
          variant="ghost"
          color="secondary"
          onClick={() => setArchiving({ kind: 'image', id: row.id, name: row.name })}
        >
          {t('image.assets.archive')}
        </Button>
      </>
    );
  }

  const visibilityColumn: ColumnSpec<Pick<ImageAssetInfo, 'agentVisible'>> = {
    key: 'agentVisible',
    title: t('image.assets.columnAgentVisible'),
    width: 112,
    render: (row) => <AgentVisibilityBadge visible={row.agentVisible} />,
  };

  const promptColumns: readonly ColumnSpec<ImagePromptAsset>[] = [
    {
      key: 'name',
      title: t('image.assets.columnName'),
      render: (row) => (
        <span dir="auto" className={css({ textStyle: 'label', whiteSpace: 'normal', overflowWrap: 'anywhere' })}>
          {row.name}
        </span>
      ),
    },
    ...(compact
      ? []
      : [
          { key: 'category', title: t('image.assets.columnCategory'), render: (row: ImagePromptAsset) => row.category },
        ]),
    visibilityColumn,
    ...(compact
      ? []
      : [
          {
            key: 'updated',
            title: t('image.assets.columnUpdated'),
            width: 184,
            render: (row: ImagePromptAsset) => <TimeText value={row.updatedAt} />,
          },
        ]),
    {
      key: 'actions',
      title: t('pages.apiKeys.actions'),
      align: 'right',
      paddingBlock: 'none',
      width: compact ? 128 : 192,
      render: (row) => (
        <div className={css({ display: 'flex', flexWrap: 'wrap', justifyContent: 'flex-end', marginInlineEnd: '-2' })}>
          <Button size="sm" variant="ghost" color="secondary" onClick={() => setEditingPrompt(row)}>
            {t('image.assets.edit')}
          </Button>
          <Button
            size="sm"
            variant="ghost"
            color="secondary"
            onClick={() => setArchiving({ kind: 'prompt', id: row.id, name: row.name })}
          >
            {t('image.assets.archive')}
          </Button>
        </div>
      ),
    },
  ];
  const assetColumns: readonly ColumnSpec<ImageAssetInfo>[] = [
    {
      key: 'preview',
      title: t('image.assets.columnPreview'),
      width: 80,
      render: (row) => (
        <ImageThumbnail
          assetId={row.id}
          alt={row.name}
          loading="lazy"
          className={css({
            bg: 'surface-muted',
            height: '40px',
            width: '40px',
            borderRadius: 'lg',
            objectFit: 'cover',
          })}
        />
      ),
    },
    {
      key: 'name',
      title: t('image.assets.columnName'),
      render: (row) => <span className={css({ textStyle: 'label' })}>{row.name}</span>,
    },
    {
      key: 'keywords',
      title: t('image.assets.columnKeywords'),
      render: (row) => (
        <span className={css({ color: row.keywords.length === 0 ? 'text-muted' : 'text', truncate: true })}>
          {row.keywords.length === 0 ? t('image.assets.keywordsEmpty') : row.keywords}
        </span>
      ),
    },
    visibilityColumn,
    { key: 'source', title: t('image.assets.columnSource'), width: 128, render: (row) => sourceLabels[row.source] },
    {
      key: 'created',
      title: t('image.assets.columnCreated'),
      width: 184,
      render: (row) => <TimeText value={row.createdAt} />,
    },
    {
      key: 'actions',
      title: t('pages.apiKeys.actions'),
      align: 'right',
      paddingBlock: 'none',
      width: 192,
      render: (row) => <RowActions>{imageActions(row, 'sm')}</RowActions>,
    },
  ];

  if (status.data !== undefined && !status.data.enabled) {
    return (
      <div className={css({ '& > :not(:last-child)': { marginBlockEnd: '5' } })}>
        <ListPageHeader title={t('image.assets.title')} />
        <Alert tone="info">
          {t('image.generate.disabledIntro')}
          <AppLink to="/image-settings">{t('image.generate.disabledLink')}</AppLink>
        </Alert>
      </div>
    );
  }

  return (
    <div className={css({ '& > :not(:last-child)': { marginBlockEnd: '5' } })}>
      <ListPageHeader title={t('image.assets.title')} />
      <ListToolbar
        trailing={
          tab === 'images' ? (
            <>
              <SourceFilter className={css({ width: '144px' })} value={source} onChange={setSource} />
              <GalleryViewSwitch view={view} onChange={changeView} />
            </>
          ) : null
        }
        onRefresh={() => void (tab === 'prompts' ? prompts.refetch() : assets.refetch())}
        refreshing={tab === 'prompts' ? prompts.isRefetching : assets.isRefetching}
      >
        <div className={css({ display: 'flex', gap: '1' })}>
          <Button
            variant={tab === 'prompts' ? 'soft' : 'ghost'}
            color="secondary"
            aria-pressed={tab === 'prompts'}
            onClick={() => setTab('prompts')}
          >
            {t('image.assets.tabPrompts')}
          </Button>
          <Button
            variant={tab === 'images' ? 'soft' : 'ghost'}
            color="secondary"
            aria-pressed={tab === 'images'}
            onClick={() => setTab('images')}
          >
            {t('image.assets.tabImages')}
          </Button>
        </div>
        {tab === 'images' ? (
          <>
            <input
              ref={fileInput}
              type="file"
              accept="image/png,image/jpeg,image/webp"
              className={css({ display: 'none' })}
              onChange={(event) => {
                const file = event.target.files?.[0];
                if (file !== undefined) {
                  upload.mutate(file);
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
        ) : (
          <Button variant="outline" color="secondary" onClick={() => setCreating(true)}>
            {t('image.assets.newAsset')}
          </Button>
        )}
      </ListToolbar>

      <PromptCreateDialog
        open={creating && tab === 'prompts'}
        onDone={() => {
          setCreating(false);
          // The page's own prompt table lives under the shared assets root;
          // the generate page's picker has its own key.
          queryClient.invalidateQueries({ queryKey: ['image-assets'] });
          queryClient.invalidateQueries({ queryKey: ['image-prompts-picker'] });
        }}
      />

      <PromptEditDialog
        target={editingPrompt}
        onClose={() => setEditingPrompt(null)}
        onSaved={(id) => {
          setEditingPrompt(null);
          queryClient.invalidateQueries({ queryKey: ['image-prompt', id], exact: true });
          queryClient.invalidateQueries({ queryKey: ['image-assets'] });
          queryClient.invalidateQueries({ queryKey: ['image-prompts-picker'] });
        }}
      />

      <AssetEditDialog
        target={editing}
        onClose={() => setEditing(null)}
        onSaved={() => {
          setEditing(null);
          queryClient.invalidateQueries({ queryKey: ['image-assets'] });
          queryClient.invalidateQueries({ queryKey: ['image-asset'] });
        }}
      />

      {tab === 'prompts' && prompts.isError ? (
        <p role="alert" className={css({ textStyle: 'body', color: 'error-text', overflowWrap: 'anywhere' })}>
          {errorMessage(prompts.error)}
        </p>
      ) : null}
      {tab === 'images' && assets.isError ? (
        <p role="alert" className={css({ textStyle: 'body', color: 'error-text', overflowWrap: 'anywhere' })}>
          {errorMessage(assets.error)}
        </p>
      ) : null}
      <div>
        {tab === 'prompts' && (prompts.isPending || prompts.data !== undefined) ? (
          <>
            <TableShell
              columns={promptColumns}
              data={prompts.data?.items ?? []}
              rowKey={(row) => row.id}
              loading={prompts.isPending || prompts.isPlaceholderData}
              minWidth={compact ? 320 : 720}
              emptyText={t('image.assets.emptyPrompts')}
            />
            <ListFooter
              count={prompts.data?.total ?? 0}
              page={promptPagination.page}
              pageCount={promptPageCount}
              busy={prompts.isPlaceholderData}
              onPageChange={promptPagination.onPageChange}
            />
          </>
        ) : null}
        {tab === 'images' && (assets.isPending || assets.data !== undefined) ? (
          <>
            {view === 'grid' ? (
              <ImageGrid
                items={assets.data?.items ?? []}
                loading={assets.isPending || assets.isPlaceholderData}
                emptyText={emptyImages}
                renderItem={(row) => (
                  <>
                    <figure>
                      <GalleryImage assetId={row.id} alt={row.description} />
                      <figcaption
                        dir="auto"
                        className={css({
                          textStyle: 'small',
                          color: 'text-muted',
                          overflowWrap: 'anywhere',
                          marginBlockStart: '2',
                        })}
                      >
                        {row.name}
                      </figcaption>
                    </figure>
                    <div
                      className={css({
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'space-between',
                        flexWrap: 'wrap',
                        marginBlockStart: '1',
                      })}
                    >
                      <AgentVisibilityBadge visible={row.agentVisible} />
                      <div className={css({ display: 'flex', flexWrap: 'wrap', marginInlineStart: 'auto' })}>
                        {imageActions(row, 'md')}
                      </div>
                    </div>
                  </>
                )}
              />
            ) : (
              <TableShell
                columns={assetColumns}
                data={assets.data?.items ?? []}
                rowKey={(row) => row.id}
                loading={assets.isPending || assets.isPlaceholderData}
                minWidth={880}
                emptyText={emptyImages}
              />
            )}
            <ListFooter
              inset={view === 'list'}
              count={assets.data?.total ?? 0}
              page={assetPagination.page}
              pageCount={assetPageCount}
              busy={assets.isPlaceholderData}
              onPageChange={assetPagination.onPageChange}
            />
          </>
        ) : null}
      </div>

      <ConfirmDialog
        open={archiving !== null}
        onOpenChange={(open) => {
          if (!open) {
            setArchiving(null);
          }
        }}
        title={archiving === null ? '' : t('image.assets.archiveConfirmTitle', { name: archiving.name })}
        description={t('image.assets.archiveConfirmDescription')}
        confirmText={t('image.assets.archive')}
        pending={archive.isPending}
        error={archive.isError ? errorMessage(archive.error) : null}
        onConfirm={() => archive.mutate()}
      />
    </div>
  );
}
