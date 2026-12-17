// Data-dense table: TanStack Table v9 (sorting) + TanStack Virtual (only visible rows in the DOM),
// rendered with Mantine styles. Columns come from the resource model, not from hand-written code.
import { Group, Paper, ScrollArea, Table, Text, UnstyledButton } from '@mantine/core';
import {
  createColumnHelper,
  createSortedRowModel,
  rowSortingFeature,
  sortFn_alphanumeric,
  sortFn_basic,
  sortFn_datetime,
  tableFeatures,
  useTable,
} from '@tanstack/react-table';
import { useVirtualizer } from '@tanstack/react-virtual';
import { useMemo, useRef, type ReactNode } from 'react';
import type { Field, Resource } from '@facet/spec-parser';
import { FieldValue } from './FieldValue';
import { getPath, pickColumns, recordId } from './format';
import { useFacetTokens } from './theme';

type Row = Record<string, unknown>;

const features = tableFeatures({
  rowSortingFeature,
  sortedRowModel: createSortedRowModel(),
  sortFns: { alphanumeric: sortFn_alphanumeric, basic: sortFn_basic, datetime: sortFn_datetime },
});
const helper = createColumnHelper<typeof features, Row>();

const sortFnFor = (f: Field): 'alphanumeric' | 'basic' | 'datetime' =>
  f.kind === 'number' || f.kind === 'meter' ? 'basic' : f.kind === 'time' || f.kind === 'date' ? 'alphanumeric' : 'alphanumeric';

export interface DataTableProps {
  readonly resource: Resource;
  readonly rows: readonly Row[];
  /** Override the automatic column choice. */
  readonly columns?: readonly Field[];
  readonly maxColumns?: number;
  /** Visible height in px; rows beyond it are virtualised. */
  readonly height?: number;
  readonly onRowClick?: (row: Row, id: string) => void;
  readonly selectedId?: string | undefined;
  readonly now?: number;
  readonly caption?: string;
}

export function DataTable({ resource, rows, columns, maxColumns = 7, height = 420, onRowClick, selectedId, now, caption }: DataTableProps): ReactNode {
  const tokens = useFacetTokens();
  const chosen = useMemo(() => columns ?? pickColumns(resource.fields, maxColumns), [columns, resource.fields, maxColumns]);
  const columnDefs = useMemo(
    () =>
      helper.columns(
        chosen.map((f) =>
          helper.accessor((row: Row) => {
            const v = getPath(row, f.path);
            return typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean' ? v : v === null || v === undefined ? '' : JSON.stringify(v);
          }, {
            id: f.path,
            header: f.label,
            sortFn: sortFnFor(f),
            sortUndefined: 'last',
            cell: (ctx) => <FieldValue field={f} value={getPath(ctx.row.original, f.path)} {...(now === undefined ? {} : { now })} />,
          }),
        ),
      ),
    [chosen, now],
  );
  const data = useMemo(() => [...rows], [rows]);
  const table = useTable({ features, columns: columnDefs, data, getRowId: (row: Row, index: number) => recordId(resource, row, index) });

  const tableRows = table.getRowModel().rows;
  const scrollRef = useRef<HTMLDivElement>(null);
  const rowHeight = Math.round(44 * tokens.density + 4);
  const virtualizer = useVirtualizer({
    count: tableRows.length,
    getScrollElement: () => scrollRef.current,
    estimateSize: () => rowHeight,
    getItemKey: (index) => tableRows[index]?.id ?? index,
    overscan: 8,
    // Rows on the first paint (and without layout, e.g. tests) before the viewport is measured.
    initialRect: { width: 0, height },
  });
  const items = virtualizer.getVirtualItems();
  const columnsTemplate = chosen.map((f) => (f.kind === 'meter' ? 'minmax(120px, 1fr)' : f.kind === 'badge' || f.kind === 'boolean' ? 'minmax(96px, 0.8fr)' : 'minmax(120px, 1.4fr)')).join(' ');

  if (rows.length === 0) {
    return (
      <Paper withBorder p="lg" radius="md">
        <Text c="dimmed" ta="center" fz="sm">No {resource.label.toLowerCase()} to show.</Text>
      </Paper>
    );
  }

  return (
    <Paper withBorder radius="md" style={{ overflow: 'hidden' }} data-facet-element="table" data-resource={resource.id}>
      <ScrollArea.Autosize mah={height} viewportRef={scrollRef} type="auto">
        <Table
          stickyHeader
          highlightOnHover
          verticalSpacing="xs"
          aria-rowcount={tableRows.length + 1}
          style={{ display: 'grid', minWidth: chosen.length * 120 }}
        >
          {caption === undefined ? null : <Table.Caption>{caption}</Table.Caption>}
          <Table.Thead style={{ display: 'grid', position: 'sticky', top: 0, zIndex: 1 }}>
            {table.getHeaderGroups().map((group) => (
              <Table.Tr key={group.id} style={{ display: 'grid', gridTemplateColumns: columnsTemplate }}>
                {group.headers.map((header) => {
                  const sorted = header.column.getIsSorted();
                  return (
                    <Table.Th
                      key={header.id}
                      aria-sort={sorted === 'asc' ? 'ascending' : sorted === 'desc' ? 'descending' : 'none'}
                      style={{ background: 'var(--mantine-color-default)' }}
                    >
                      <UnstyledButton onClick={header.column.getToggleSortingHandler()} w="100%">
                        <Group gap={4} wrap="nowrap" justify="space-between">
                          <Text fz="xs" fw={600} tt="uppercase" c="dimmed" lts={0.3} truncate>
                            {header.isPlaceholder ? null : <table.FlexRender header={header} />}
                          </Text>
                          <Text fz="xs" c="dimmed" aria-hidden>
                            {sorted === 'asc' ? '▲' : sorted === 'desc' ? '▼' : ''}
                          </Text>
                        </Group>
                      </UnstyledButton>
                    </Table.Th>
                  );
                })}
              </Table.Tr>
            ))}
          </Table.Thead>
          <Table.Tbody style={{ display: 'grid', position: 'relative', height: virtualizer.getTotalSize() }}>
            {items.map((item) => {
              const row = tableRows[item.index];
              if (row === undefined) return null;
              const selected = row.id === selectedId;
              return (
                <Table.Tr
                  key={row.id}
                  data-index={item.index}
                  data-row-id={row.id}
                  aria-rowindex={item.index + 2}
                  aria-selected={selected}
                  ref={virtualizer.measureElement}
                  onClick={onRowClick === undefined ? undefined : () => onRowClick(row.original, row.id)}
                  onKeyDown={onRowClick === undefined ? undefined : (e) => { if (e.key === 'Enter') onRowClick(row.original, row.id); }}
                  tabIndex={onRowClick === undefined ? undefined : 0}
                  style={{
                    display: 'grid',
                    gridTemplateColumns: columnsTemplate,
                    position: 'absolute',
                    transform: `translateY(${String(item.start)}px)`,
                    width: '100%',
                    cursor: onRowClick === undefined ? undefined : 'pointer',
                    background: selected ? 'var(--mantine-color-accent-light)' : undefined,
                  }}
                >
                  {row.getAllCells().map((cell) => (
                    <Table.Td key={cell.id} style={{ display: 'flex', alignItems: 'center', minWidth: 0, overflow: 'hidden' }}>
                      <table.FlexRender cell={cell} />
                    </Table.Td>
                  ))}
                </Table.Tr>
              );
            })}
          </Table.Tbody>
        </Table>
      </ScrollArea.Autosize>
    </Paper>
  );
}
