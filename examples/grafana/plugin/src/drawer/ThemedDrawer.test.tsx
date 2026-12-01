import React from 'react';
import { act, render, screen } from '@testing-library/react';
import { config, getAppEvents, ThemeChangedEvent } from '@grafana/runtime';
import { useTheme2 } from '@grafana/ui';
import type { GrafanaTheme2 } from '@grafana/data';
import { ThemedDrawer } from './mount';

jest.mock('@grafana/data', () => ({ ThemeContext: React.createContext(null) }));
jest.mock('@grafana/ui', () => ({
  useTheme2: () => React.useContext(jest.requireMock('@grafana/data').ThemeContext),
}));
jest.mock('./Drawer', () => ({ Drawer: () => null }));

const lightTheme = { name: 'Light', isDark: false } as GrafanaTheme2;
const darkTheme = { name: 'Dark', isDark: true } as GrafanaTheme2;
let themeListener: ((event: { payload: typeof darkTheme }) => void) | undefined;
const unsubscribe = jest.fn();
const subscribe = jest.fn((_event: unknown, listener: typeof themeListener) => {
  themeListener = listener;
  return { unsubscribe };
});

jest.mock('@grafana/runtime', () => ({
  config: { theme2: undefined },
  getAppEvents: jest.fn(() => ({ subscribe })),
  ThemeChangedEvent: class ThemeChangedEvent {},
}));

beforeEach(() => {
  unsubscribe.mockReset();
  themeListener = undefined;
  Object.assign(config, { theme2: lightTheme });
});

function ThemeProbe() {
  const theme = useTheme2();
  return <output data-testid="theme-name">{theme.name}</output>;
}

test('separate root reads public theme and follows ThemeChangedEvent', () => {
  const view = render(<ThemedDrawer><ThemeProbe /></ThemedDrawer>);
  expect(screen.getByTestId('theme-name')).toHaveTextContent('Light');
  expect(getAppEvents).toHaveBeenCalled();

  act(() => themeListener?.({ payload: darkTheme }));
  expect(screen.getByTestId('theme-name')).toHaveTextContent('Dark');

  view.unmount();
  expect(unsubscribe).toHaveBeenCalledTimes(1);
});

test('ThemeChangedEvent is the subscribed public event', () => {
  render(<ThemedDrawer />);
  expect(subscribe.mock.calls.some(([event]) => event === ThemeChangedEvent)).toBe(true);
});
