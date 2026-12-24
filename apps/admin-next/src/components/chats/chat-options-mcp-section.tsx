import { Card } from '@tuuject/koi-react/card';
import { Checkbox } from '@tuuject/koi-react/checkbox';
import { RadioGroup } from '@tuuject/koi-react/radio-group';
import { css } from '@tuuject/koi-react/styled-system/css';
import { Switch } from '@tuuject/koi-react/switch';
import type { ReactElement } from 'react';
import { useTranslation } from 'react-i18next';
import { PageSection } from '@/components/sectioned-page';
import type { McpServerView } from '@/lib/api/mcp-servers.ts';
import { errorMessage } from '@/lib/errors';
import type { McpDraft } from './chat-options-draft.ts';
import { type BindingDraft, bindingChoices, reconcileBindingDrafts } from './mcp-binding-draft.ts';

export function McpSection({
  servers,
  loading,
  serversError,
  draft,
  error,
  disabled,
  onChange,
}: {
  readonly servers: readonly McpServerView[] | undefined;
  readonly loading: boolean;
  readonly serversError: unknown;
  readonly draft: McpDraft | null;
  readonly error: string | undefined;
  readonly disabled: boolean;
  readonly onChange: (patch: Partial<McpDraft>) => void;
}): ReactElement {
  const { t } = useTranslation();
  if (loading) {
    return (
      <PageSection id="mcp" title={t('pages.chats.mcpTitle')}>
        <p className={css({ margin: '0', color: 'text-muted' })}>{t('common.loading')}</p>
      </PageSection>
    );
  }
  if (draft === null || servers === undefined) {
    return (
      <PageSection id="mcp" title={t('pages.chats.mcpTitle')}>
        <p role="alert" className={css({ margin: '0', color: 'error-text' })}>
          {errorMessage(serversError)}
        </p>
      </PageSection>
    );
  }
  const effective = reconcileBindingDrafts(draft.drafts, servers);
  const setDraft = (server: string, patch: (item: BindingDraft) => BindingDraft): void => {
    const existing = effective.get(server);
    if (existing === undefined) {
      return;
    }
    // Reconcile only for display: the edit merges into the full map, so a saved
    // binding whose alias is missing from a stale server list is preserved.
    const next = new Map(effective);
    for (const [alias, value] of draft.drafts) {
      if (!next.has(alias)) {
        next.set(alias, value);
      }
    }
    next.set(server, patch(existing));
    onChange({ drafts: next });
  };
  return (
    <PageSection id="mcp" title={t('pages.chats.mcpTitle')}>
      <fieldset
        disabled={disabled}
        className={css({
          minInlineSize: '0',
          margin: '0',
          padding: '0',
          border: '0',
          '& > :not(:last-child)': { marginBlockEnd: '5' },
        })}
      >
        <RadioGroup
          label={t('pages.chats.colMcp')}
          value={draft.mode}
          onChange={(value) => {
            if (value === 'inherit' || value === 'none' || value === 'explicit') {
              onChange({ mode: value });
            }
          }}
          options={[
            { value: 'inherit', label: t('pages.chats.mcpInherit'), description: t('pages.chats.mcpInheritHint') },
            { value: 'none', label: t('pages.chats.mcpNone'), description: t('pages.chats.mcpNoneHint') },
            { value: 'explicit', label: t('pages.chats.mcpExplicit'), description: t('pages.chats.mcpExplicitHint') },
          ]}
        />
        {draft.mode === 'explicit' && servers !== undefined ? (
          <div className={css({ display: 'flex', flexDirection: 'column', gap: '3' })}>
            {servers.map((server) => {
              const item = effective.get(server.alias);
              if (item === undefined) {
                return null;
              }
              const choices = bindingChoices(server, item);
              const noDiscovery = server.tools === '*' && server.advertised_tools.length === 0;
              return (
                <Card key={server.alias} variant="filled" className={css({ gap: '3' })}>
                  <div className={css({ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: '2' })}>
                    <div className={css({ display: 'flex', alignItems: 'center', gap: '2', textStyle: 'label' })}>
                      <Switch
                        checked={item.bound}
                        onCheckedChange={(next) => setDraft(server.alias, (current) => ({ ...current, bound: next }))}
                        aria-label={`${t('pages.chats.mcpBind')} ${server.alias}`}
                      />
                      <span className={css({ fontFamily: 'mono' })}>{server.alias}</span>
                    </div>
                    <span className={css({ textStyle: 'small', color: 'text-muted' })}>
                      {server.tools === '*' ? t('mcp.toolsAll') : server.tools.join(', ')}
                    </span>
                  </div>
                  {item.bound ? (
                    <div className={css({ display: 'flex', flexDirection: 'column', gap: '2' })}>
                      <RadioGroup
                        label={t('pages.chats.mcpToolsLabel')}
                        value={item.allTools ? 'all' : 'selected'}
                        onChange={(value) => {
                          if (value === 'all' || value === 'selected') {
                            setDraft(server.alias, (current) => ({ ...current, allTools: value === 'all' }));
                          }
                        }}
                        options={[
                          { value: 'all', label: t('mcp.toolsAll') },
                          { value: 'selected', label: t('pages.chats.mcpSelectedTools') },
                        ]}
                      />
                      {noDiscovery && item.tools.size > 0 ? (
                        <p className={css({ margin: '0', textStyle: 'small', color: 'text-muted' })}>
                          {t('pages.chats.mcpSavedToolsOnly')}
                        </p>
                      ) : null}
                      {!item.allTools ? (
                        choices.length === 0 ? (
                          <p className={css({ margin: '0', textStyle: 'small', color: 'text-muted' })}>
                            {t('pages.chats.mcpAllToolsOnly')}
                          </p>
                        ) : (
                          <div className={css({ display: 'flex', flexWrap: 'wrap', gap: '2' })}>
                            {choices.map((tool) => (
                              <Checkbox
                                key={tool}
                                label={tool}
                                checked={item.tools.has(tool)}
                                disabled={disabled}
                                onCheckedChange={(checked) =>
                                  setDraft(server.alias, (current) => {
                                    const tools = new Set(current.tools);
                                    if (checked) {
                                      tools.add(tool);
                                    } else {
                                      tools.delete(tool);
                                    }
                                    return { ...current, tools };
                                  })
                                }
                              />
                            ))}
                          </div>
                        )
                      ) : null}
                    </div>
                  ) : null}
                </Card>
              );
            })}
          </div>
        ) : null}
      </fieldset>
      {error === undefined ? null : (
        <p role="alert" className={css({ textStyle: 'body', color: 'error-text' })}>
          {error}
        </p>
      )}
    </PageSection>
  );
}
