import createConfig from '../build/webpack.config';

test('loads lazy chunks from the plugin asset directory on Grafana', () => {
  expect(createConfig().output?.publicPath).toBe('public/plugins/sbintuitions-monitor-app/');
});

test('uses Grafana shared React and ReactDOM runtimes without an unavailable client subpath', () => {
  expect(createConfig().externals).toEqual(expect.arrayContaining(['react', 'react-dom']));
  expect(createConfig().externals).not.toContain('react-dom/client');
});
