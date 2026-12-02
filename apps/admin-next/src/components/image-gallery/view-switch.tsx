import { css } from '@tuuject/koi-react/styled-system/css';
import { Tabs } from '@tuuject/koi-react/tabs';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { GridViewIcon, ListViewIcon } from '@/components/icons';

type GalleryView = 'list' | 'grid';

export function useGalleryView(page: 'image-assets' | 'image-generations') {
  const key = `admin-${page}-view`;
  const [view, setView] = useState<GalleryView>(() => {
    try {
      return localStorage.getItem(key) === 'list' ? 'list' : 'grid';
    } catch {
      return 'grid';
    }
  });

  function changeView(next: string) {
    if (next === 'list' || next === 'grid') {
      setView(next);
      try {
        localStorage.setItem(key, next);
      } catch {
        // The in-memory choice still applies when storage is unavailable.
      }
    }
  }

  return { view, changeView };
}

const srOnly = css({ srOnly: true });

export function GalleryViewSwitch({
  view,
  onChange,
}: {
  readonly view: GalleryView;
  readonly onChange: (view: string) => void;
}) {
  const { t } = useTranslation();
  return (
    <Tabs
      label={t('image.gallery.view')}
      value={view}
      onChange={onChange}
      items={[
        {
          value: 'list',
          label: (
            <>
              <ListViewIcon />
              <span className={srOnly}>{t('image.gallery.listView')}</span>
            </>
          ),
        },
        {
          value: 'grid',
          label: (
            <>
              <GridViewIcon />
              <span className={srOnly}>{t('image.gallery.gridView')}</span>
            </>
          ),
        },
      ]}
    />
  );
}
