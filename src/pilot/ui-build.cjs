const path = require('node:path')
const esbuild = require('esbuild')
const fs = require('node:fs')
const src = path.resolve(__dirname, '../renderer/src')

const options = {
  entryPoints: [path.join(__dirname, 'panel.tsx')],
  alias: { '@': src },
  bundle: true,
  platform: 'browser',
  minify: true,
  legalComments: 'inline',
  jsx: 'automatic',
  target: 'chrome136',
  write: false,
  define: { 'import.meta.hot': 'false', 'process.env.NODE_ENV': '"production"' },
  plugins: [
    {
      name: 'isolated-language',
      setup(build) {
        build.onResolve({ filter: /[.]json[?]url$/ }, (args) => ({
          path: args.path,
          namespace: 'catalog'
        }))
        build.onLoad({ filter: /.*/, namespace: 'catalog' }, () => ({
          contents: 'export default ""'
        }))
      }
    }
  ]
}
module.exports = async function buildPanel(out) {
  const result = await esbuild.build(options)
  if (result.outputFiles.length !== 1) {
    throw new Error('unexpected assets')
  }
  fs.writeFileSync(out, result.outputFiles[0].contents, { flag: 'wx' })
}
