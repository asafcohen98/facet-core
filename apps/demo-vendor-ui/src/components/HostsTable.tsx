import {
  Button,
  DataTable,
  DataTableSkeleton,
  Table,
  TableBody,
  TableCell,
  TableContainer,
  TableHead,
  TableHeader,
  TableRow,
  Tag,
} from '@carbon/react';
import { clampScore, formatRelative, riskBand, riskTagType } from '../format';

export interface HostRow {
  /** Unique key of the device. */
  id: string;
  /** Device name. */
  name: string;
  /** Operating system. */
  platform: string;
  /** Person responsible for the device. */
  assignee: string;
  /** Risk, 0 to 100. */
  risk: number;
  /** Network address. */
  address: string;
  /** "contained" when the device is cut off from the network. */
  state: 'active' | 'contained';
  /** Last time the device checked in (ISO 8601). */
  lastCheckIn: string;
}

export interface HostsTableProps {
  /** Devices to list. */
  rows: HostRow[];
  /** Table title. */
  title?: string;
  /** Text under the title. */
  description?: string;
  /** Shows a loading skeleton instead of rows. */
  loading?: boolean;
  /** Fired when the user asks to contain an active device. */
  onContain?: (id: string) => void;
  /** Fired when the user asks to release a contained device. */
  onRelease?: (id: string) => void;
  /** Reference time for "5 min ago" labels; defaults to now. */
  now?: number;
}

const headers = [
  { key: 'name', header: 'Device' },
  { key: 'platform', header: 'Platform' },
  { key: 'assignee', header: 'Assignee' },
  { key: 'risk', header: 'Risk' },
  { key: 'address', header: 'Address' },
  { key: 'state', header: 'State' },
  { key: 'lastCheckIn', header: 'Last check-in' },
];

/** Halvard's device inventory table. */
export function HostsTable({ rows, title = 'Devices', description, loading = false, onContain, onRelease, now }: HostsTableProps) {
  const hasActions = Boolean(onContain || onRelease);
  if (loading) return <DataTableSkeleton headers={headers} columnCount={headers.length} rowCount={5} showToolbar={false} />;

  const byId = new Map(rows.map((r) => [r.id, r]));
  const tableRows = rows.map((r) => ({ ...r, risk: String(clampScore(r.risk)) }));

  return (
    <DataTable rows={tableRows} headers={headers} isSortable size="md">
      {({ rows: dtRows, headers: dtHeaders, getHeaderProps, getRowProps, getTableProps, getTableContainerProps }) => (
        <TableContainer title={title} description={description} {...getTableContainerProps()}>
          <Table {...getTableProps()} aria-label={title}>
            <TableHead>
              <TableRow>
                {dtHeaders.map((h) => {
                  const { key, isSortable, ...props } = getHeaderProps({ header: h });
                  return (
                    <TableHeader key={key} {...props} isSortable={isSortable ?? false}>
                      {h.header}
                    </TableHeader>
                  );
                })}
                {hasActions ? <TableHeader aria-label="Actions" /> : null}
              </TableRow>
            </TableHead>
            <TableBody>
              {dtRows.map((dtRow) => {
                const row = byId.get(dtRow.id);
                if (!row) return null;
                const { key, ...rowProps } = getRowProps({ row: dtRow });
                return (
                  <TableRow key={key} {...rowProps}>
                    <TableCell>{row.name}</TableCell>
                    <TableCell>{row.platform}</TableCell>
                    <TableCell>{row.assignee}</TableCell>
                    <TableCell>
                      <Tag type={riskTagType[riskBand(clampScore(row.risk))]} size="sm">
                        {clampScore(row.risk)}
                      </Tag>
                    </TableCell>
                    <TableCell>{row.address}</TableCell>
                    <TableCell>
                      <Tag type={row.state === 'contained' ? 'red' : 'green'} size="sm">
                        {row.state === 'contained' ? 'Contained' : 'Active'}
                      </Tag>
                    </TableCell>
                    <TableCell>
                      <time dateTime={row.lastCheckIn}>{formatRelative(row.lastCheckIn, now)}</time>
                    </TableCell>
                    {hasActions ? (
                      <TableCell>
                        {row.state === 'active' && onContain ? (
                          <Button kind="danger--ghost" size="sm" onClick={() => onContain(row.id)}>
                            Contain
                          </Button>
                        ) : null}
                        {row.state === 'contained' && onRelease ? (
                          <Button kind="ghost" size="sm" onClick={() => onRelease(row.id)}>
                            Release
                          </Button>
                        ) : null}
                      </TableCell>
                    ) : null}
                  </TableRow>
                );
              })}
            </TableBody>
          </Table>
        </TableContainer>
      )}
    </DataTable>
  );
}
