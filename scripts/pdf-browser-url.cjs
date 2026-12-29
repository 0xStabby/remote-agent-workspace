// Webpack normally resolves import.meta.url to the build machine's absolute
// file URL. PDF.js runs in a browser or its dedicated worker in this app.
module.exports = function pdfBrowserUrl(source) {
  return source.replaceAll('import.meta.url', 'globalThis.location.href');
};
