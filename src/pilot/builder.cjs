const base = require('../../config/electron-builder.config.cjs')
module.exports = {
  ...base,
  asarUnpack: [...base.asarUnpack, 'out/pilot/**'],
  extraMetadata: { ...base.extraMetadata, main: './out/pilot/entry.cjs' }
}
