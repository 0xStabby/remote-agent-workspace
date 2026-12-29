const path = require('node:path');
const fs = require('node:fs');
class PublicArtworkPlugin {
  apply(compiler) {
    compiler.hooks.thisCompilation.tap('PublicArtwork', (compilation) => {
      compilation.hooks.processAssets.tap(
        {
          name: 'PublicArtwork',
          stage: compiler.webpack.Compilation.PROCESS_ASSETS_STAGE_ADDITIONAL,
        },
        () => {
          for (const file of [
            'manifest.webmanifest',
            'app-icon-192.png',
            'app-icon-512.png',
            'popout.html',
            'logo.svg',
            'favicon.svg',
            'favicon.ico',
            'apple-touch-icon.png',
            'og-image.png',
          ])
            compilation.emitAsset(
              file,
              new compiler.webpack.sources.RawSource(
                fs.readFileSync(path.join(__dirname, 'public', file)),
              ),
            );
        },
      );
    });
  }
}
const HtmlWebpackPlugin = require('html-webpack-plugin');
const MiniCssExtractPlugin = require('mini-css-extract-plugin');
module.exports = {
  entry: './src/main.tsx',
  output: {
    path: path.resolve(__dirname, 'dist/public'),
    filename: 'assets/app.[contenthash].js',
    chunkFilename: 'assets/chunk.[id].[contenthash].js',
    publicPath: '/',
    clean: true,
  },
  resolve: { extensions: ['.tsx', '.ts', '.js'], extensionAlias: { '.js': ['.ts', '.js'] } },
  module: {
    rules: [
      {
        test: /[\\/]pdfjs-dist[\\/]build[\\/]pdf(?:\.worker)?\.mjs$/,
        loader: path.resolve(__dirname, 'scripts/pdf-browser-url.cjs'),
      },
      {
        test: /\.tsx?$/,
        exclude: /node_modules/,
        use: { loader: 'ts-loader', options: { transpileOnly: true } },
      },
      { test: /\.css$/, use: [MiniCssExtractPlugin.loader, 'css-loader'] },
    ],
  },
  plugins: [
    new PublicArtworkPlugin(),
    new HtmlWebpackPlugin({ template: 'public/index.html' }),
    new MiniCssExtractPlugin({ filename: 'assets/app.[contenthash].css' }),
  ],
  performance: { maxAssetSize: 1400000, maxEntrypointSize: 1600000 },
};
