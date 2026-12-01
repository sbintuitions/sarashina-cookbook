import React from 'react';
import ReactDOM from 'react-dom';
import { DRAWER_ROOT_ID, mountDrawer, ThemedDrawer } from './mount';

jest.mock('react-dom', () => ({ createRoot: jest.fn() }));
jest.mock('@grafana/data', () => ({ ThemeContext: React.createContext(null) }));
jest.mock('@grafana/runtime', () => ({ config: {}, getAppEvents: jest.fn(), ThemeChangedEvent: class {} }));
jest.mock('./Drawer', () => ({ Drawer: () => null }));

const render = jest.fn();
const unmount = jest.fn();
const createRoot = (ReactDOM as unknown as { createRoot: jest.Mock }).createRoot;

beforeEach(() => {
  document.getElementById(DRAWER_ROOT_ID)?.remove();
  render.mockReset();
  unmount.mockReset();
  (createRoot as jest.Mock).mockReset().mockReturnValue({ render, unmount });
});

test('preloader mounts one shared themed React root at the end of body', () => {
  const first = mountDrawer(document);
  const second = mountDrawer(document);

  expect(first).toBe(second);
  expect(createRoot).toHaveBeenCalledTimes(1);
  expect(document.body.lastElementChild).toHaveAttribute('id', DRAWER_ROOT_ID);
  expect(document.querySelectorAll(`#${DRAWER_ROOT_ID}`)).toHaveLength(1);
  expect(render).toHaveBeenCalledTimes(1);
  expect(render.mock.calls[0][0]).toEqual(<ThemedDrawer />);
});
