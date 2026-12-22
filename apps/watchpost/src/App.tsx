import { Link, Route, Routes } from 'react-router';
import { AlertsTable } from './AlertsTable';

// The whole product: a sidebar, several pages. Cordon lifts only the alerts table.
export function App() {
  return (
    <div className="shell">
      <nav>
        <Link to="/teams/northwind/alerts">Alerts</Link> <Link to="/settings">Settings</Link>
      </nav>
      <main>
        <Routes>
          <Route path="/teams/:teamId/alerts" element={<AlertsTable />} />
          <Route path="/settings" element={<p>Settings</p>} />
          <Route path="*" element={<p>Pick a page</p>} />
        </Routes>
      </main>
    </div>
  );
}
