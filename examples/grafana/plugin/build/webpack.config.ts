import path from 'node:path';
import CopyWebpackPlugin from 'copy-webpack-plugin';
import ForkTsCheckerWebpackPlugin from 'fork-ts-checker-webpack-plugin';
import type { Configuration } from 'webpack';

export default (env: { production?: boolean } = {}): Configuration => ({
  mode: env.production ? 'production' : 'development',
  devtool: env.production ? 'source-map' : 'eval-source-map',
  entry: path.resolve(process.cwd(), 'src/module.tsx'),
  output: {
    path: path.resolve(process.cwd(), 'dist'),
    filename: 'module.js',
    chunkFilename: '[name].js',
    library: { type: 'amd' },
    publicPath: 'public/plugins/sbintuitions-monitor-app/',
    clean: true,
  },
  externals: [
    'react', 'react-dom', 'react-router-dom', '@grafana/data', '@grafana/runtime', '@grafana/ui', '@grafana/schema',
    { rxjs: 'rxjs', 'rxjs/operators': 'rxjs/operators' },
  ],
  resolve: { extensions: ['.ts', '.tsx', '.js'] },
  module: {
    rules: [{
      test: /\.[jt]sx?$/,
      exclude: /node_modules/,
      use: { loader: 'swc-loader', options: { jsc: { parser: { syntax: 'typescript', tsx: true }, target: 'es2022' } } },
    }],
  },
  plugins: [
    new CopyWebpackPlugin({ patterns: [
      { from: 'src/plugin.json', to: 'plugin.json' },
      { from: 'src/img', to: 'img' },
    ] }),
    new ForkTsCheckerWebpackPlugin({ typescript: { configFile: path.resolve(process.cwd(), 'build/tsconfig.json') } }),
  ],
});
