import type { Preview } from '@storybook/react-vite';
import { themeGlobalTypes, themeInitialGlobals, withTheme } from '@wadeck-app/dsl-ui/storybook-preview';
import './preview.css';

const preview: Preview = {
  decorators: [withTheme],
  globalTypes: themeGlobalTypes,
  initialGlobals: themeInitialGlobals,
  parameters: { layout: 'padded' },
};

export default preview;
