// Acme's own invoice table inside an AI agent. This is the component Acme Billing shows on its own site
// (../portal/AcmeInvoices), unchanged. The only difference is where Cordon is reached: on the site through
// Cordon's HTTP API, here through the agent's MCP bridge. Cordon still decides every row, field and button
// for the signed-in person, and every refund still goes through its Action Gate.
import { App } from '@modelcontextprotocol/ext-apps';
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { createMcpAppClient } from '@facet/embed';
import { AcmeInvoices } from '../portal/AcmeInvoices';
import './app.css';

const app = new App({ name: 'acme-billing-invoices', version: '1.0.0' }, {}, { autoResize: true });
// The client listens to the host itself: the assistant's tool call (which invoices) and the frame's size.
const cordon = createMcpAppClient(app);
// Follow the host's light or dark theme, as Acme's components already support.
const applyTheme = () => document.documentElement.classList.toggle('dark', cordon.layout().theme === 'dark');
cordon.onLayout(applyTheme);

const root = document.getElementById('root');
if (root === null) throw new Error('no #root');
createRoot(root).render(
  <StrictMode>
    <div className="p-1">
      <AcmeInvoices client={cordon} customer="" />
    </div>
  </StrictMode>,
);
void app.connect().then(applyTheme);
