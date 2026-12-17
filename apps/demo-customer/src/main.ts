import { renderPlaceholder } from './placeholder';

const container = document.getElementById('root');
if (!container) throw new Error('#root not found');
renderPlaceholder(container, 'Acme Bank: security overview');
