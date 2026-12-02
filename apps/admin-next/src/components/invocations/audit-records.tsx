import { css } from '@tuuject/koi-react/styled-system/css';
import type React from 'react';
import type { ReactElement } from 'react';
import { type ColumnSpec, KvList, LazyDetails, TableShell, type TableShellProps } from '@/components/business';
import { useContainerWidth } from '@/hooks/use-container-width';

interface AuditRecordsProps<T>
  extends Pick<TableShellProps<T>, 'columns' | 'data' | 'rowKey' | 'expandedRender' | 'isExpandable'> {
  /** Columns the record list's summary line shows first, then second, then as its trailing badge. */
  readonly summaryKeys: readonly [title: string, subtitle: string, trailing?: string];
  /**
   * Container width a table needs to stay readable; narrower gets the record
   * list. Dense tables need more room, so each tab states its own minimum.
   */
  readonly minTableWidth?: number;
  /**
   * Plain-text stand-ins for summary columns, by column key. A key listed here
   * is drawn with this renderer in the summary and keeps its normal render in
   * the record body: a native `<summary>` is itself a control, so it may only
   * hold text — the copy button and the record link live one tap below.
   */
  readonly summaryText?: Readonly<Record<string, (row: T) => React.ReactNode>>;
  /**
   * Replaces the summary-plus-details record with a row of its own. For a table
   * whose free-text column *is* the record (a transcript's message body), the
   * content belongs in the narrow row itself, not behind a disclosure.
   */
  readonly narrowRow?: (row: T) => React.ReactNode;
}

const recordClass = css({
  borderBlockEndWidth: '1px',
  borderColor: 'divider',
  '& > summary': { display: 'flex', minHeight: '12', paddingBlock: '2' },
  '&[open]': { paddingBlockEnd: '4' },
});

const summaryClass = css({
  display: 'grid',
  gridTemplateColumns: 'minmax(0, 1fr) auto',
  alignItems: 'center',
  flex: '1',
  minWidth: '0',
  gap: '3',
  color: 'text',
  overflowWrap: 'anywhere',
});

const fieldsClass = css({
  gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 8rem), 1fr))',
  gap: '3',
});

const narrowRowClass = css({ borderBlockEndWidth: '1px', borderColor: 'divider', paddingBlock: '3' });

/**
 * The same audit rows as a table on wide screens and as a record list on
 * narrow ones. The switch follows the container, not the viewport: beside the
 * left navigation a 1280px window leaves barely 980px for the table, and a
 * fixed-layout table with a dozen columns there squeezes every value into a
 * column of broken words. A narrow screen keeps every field — the summary
 * shows two of them and the rest wait in the expanded body.
 */
export function AuditRecords<T>({
  summaryKeys,
  minTableWidth = 900,
  summaryText,
  narrowRow,
  ...table
}: AuditRecordsProps<T>): ReactElement {
  const [measure, width] = useContainerWidth();
  const { columns, data, rowKey, expandedRender, isExpandable } = table;
  const [titleKey, subtitleKey, trailingKey] = summaryKeys;
  const title = columns.find((column) => column.key === titleKey);
  const subtitle = columns.find((column) => column.key === subtitleKey);
  const trailing = columns.find((column) => column.key === (trailingKey ?? 'state'));
  const fields = columns.filter((column) => {
    if (column === trailing) {
      return false;
    }
    // A column shown as plain text in the summary keeps its real render below.
    if (column === title || column === subtitle) {
      return summaryText?.[column.key] !== undefined;
    }
    return true;
  });
  const summaryRenderer = (column: ColumnSpec<T> | undefined): ((row: T) => React.ReactNode) | undefined => {
    if (column === undefined) {
      return undefined;
    }
    return summaryText?.[column.key] ?? column.render;
  };
  const renderTitle = summaryRenderer(title);
  const renderSubtitle = summaryRenderer(subtitle);

  const renderRecord = (row: T): ReactElement => {
    if (narrowRow !== undefined) {
      return (
        <div key={rowKey(row)} className={narrowRowClass}>
          {narrowRow(row)}
        </div>
      );
    }
    return (
      <LazyDetails
        key={rowKey(row)}
        className={recordClass}
        summary={
          <span className={summaryClass}>
            <span>
              <span>{renderTitle?.(row)}</span>
              {subtitle === undefined || renderSubtitle === undefined ? null : (
                <span className={css({ display: 'block', color: 'text-muted', textStyle: 'small' })}>
                  {subtitle.title} {renderSubtitle(row)}
                </span>
              )}
            </span>
            <span>{trailing?.render(row)}</span>
          </span>
        }
      >
        <KvList
          columns={1}
          className={fieldsClass}
          items={fields.map((column) => ({ label: column.title, value: column.render(row) }))}
        />
        {expandedRender !== undefined && (isExpandable?.(row) ?? true) ? (
          <div className={css({ marginBlockStart: '4' })}>{expandedRender(row)}</div>
        ) : null}
      </LazyDetails>
    );
  };

  // Not measured yet: the empty container still takes its width, and the rows
  // wait a paint instead of being committed twice per tab switch.
  if (width === null) {
    return <div ref={measure} />;
  }
  return (
    <div ref={measure}>{width >= minTableWidth ? <TableShell {...table} /> : <div>{data.map(renderRecord)}</div>}</div>
  );
}
