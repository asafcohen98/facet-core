import { HostsTable as HostsTable1, type HostRow as HostRow1, type HostsTableProps as HostsTableProps1 } from '../components/HostsTable';

/** Halvard UI 1.1.0: the device's display name is now `label` (it was `name`). */
export interface HostRow {
  /** Unique key of the device. */
  id: string;
  /** Device name. */
  label: string;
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

export interface HostsTableProps extends Omit<HostsTableProps1, 'rows'> {
  /** Devices to list. */
  rows: HostRow[];
}

/** Halvard's device inventory table. */
export function HostsTable({ rows, ...rest }: HostsTableProps) {
  return <HostsTable1 {...rest} rows={rows.map(({ label, ...r }): HostRow1 => ({ ...r, name: label }))} />;
}
