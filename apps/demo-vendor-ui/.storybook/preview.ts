import '@carbon/styles/css/styles.css';
import { definePreview } from '@storybook/react-vite';

export default definePreview({
  addons: [],
  parameters: {
    layout: 'padded',
    controls: { expanded: true },
  },
});
