// Dedicated, opt-in receipt view. No provider discovery, updater or server during a probe.
const { app, BrowserWindow } = require('electron')
const path = require('node:path')
const fs = require('node:fs')
const assert = require('node:assert/strict')
const { sha } = require('./policy.cjs')
const { ipcMain } = require('electron')
const probe = process.env.ORCA_BACKGROUND_LAUNCH === '1'
const host = process.platform === 'darwin'
const installer = path.join(
  path.dirname(process.execPath),
  host ? '../../..' : '.',
  'pilot-install.json'
)
const manual = app.isPackaged && !probe && fs.existsSync(installer)
let home = process.env.ORCA_R2_HOME
let profile = process.env.ORCA_R2_PROFILE
app.setName('Orca R2')
if (manual) {
  const config = JSON.parse(fs.readFileSync(installer))
  assert(config.commit === require('../package.json').commit)
  home = config.home
  profile = config.profile
  process.env.ORCA_R2 = '1'
}
if (
  process.env.ORCA_GENERATE_COMPILE_CACHE === '1' &&
  app.isPackaged &&
  process.env.ORCA_BACKGROUND_LAUNCH === '1' &&
  (process.platform !== 'darwin' ||
    fs.existsSync(path.join(process.resourcesPath, 'node-compile-cache', '.generating')))
) {
  require('../main/index.js')
} else if (!profile) {
  app.exit(2)
} else {
  assert(
    path.isAbsolute(profile) &&
      fs.realpathSync(profile) === profile &&
      path.basename(profile).startsWith('r2-profile-')
  )
  app.setPath('userData', profile)
  app.setPath('sessionData', profile)
  app.setPath('logs', path.join(profile, 'logs'))
  app.commandLine.appendSwitch('disable-background-networking')
  app.commandLine.appendSwitch('disable-component-update')
  if (probe) {
    app.dock?.hide()
  }
  const marker = path.join(profile, 'smoke.json')
  const gate = process.env.ORCA_R2 === '1'
  const report = { platform: process.platform, version: app.getVersion(), gate }
  let finished = false
  let watchdog
  const finish = (code) => {
    if (finished) {
      return
    }
    finished = true
    clearTimeout(watchdog)
    fs.writeFileSync(marker, JSON.stringify({ ...report, exit: code }), { flag: 'wx' })
    app.exit(code)
  }
  app
    .whenReady()
    .then(async () => {
      const manifest = require('./manifest.json')
      assert.equal(manifest.version, app.getVersion())
      assert.equal(manifest.commit, require('../package.json').commit)
      for (const [name, h] of Object.entries(manifest.files)) {
        assert.equal(sha(fs.readFileSync(path.join(__dirname, name))), h)
      }
      Object.assign(report, {
        commit: manifest.commit,
        verified: true,
        defaultEnabled: manifest.defaultEnabled
      })
      const panel =
        host && home
          ? require('./settings.cjs').settings(home, (state) => {
              if (!view.isDestroyed()) {
                view.webContents.send('pilot:state', state)
              }
            })
          : null
      const view = new BrowserWindow({
        width: 920,
        height: 880,
        minWidth: 420,
        useContentSize: true,
        show: Boolean(manual),
        webPreferences: {
          preload: path.join(__dirname, 'preload.cjs'),
          offscreen: process.platform === 'win32' && probe,
          contextIsolation: true,
          sandbox: true,
          nodeIntegration: false,
          backgroundThrottling: false
        }
      })
      view.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
      view.webContents.on('will-navigate', (event) => event.preventDefault())
      ipcMain.handle('pilot:action', (event, op, arg) => {
        assert(event.sender === view.webContents && event.senderFrame === event.sender.mainFrame)
        if (!panel) {
          assert(op === 'read')
          return {
            windows: !host,
            disabled: true,
            approved: false,
            source: 'Mac · Dusk',
            steps: [],
            tests: 0
          }
        }
        return panel.invoke(op, arg)
      })
      view.on('closed', () => {
        panel?.close()
        ipcMain.removeHandler('pilot:action')
        app.quit()
      })
      await view.loadFile(path.join(__dirname, 'panel.html'))
      report.hidden = !view.isVisible()
      if (manual) {
        return
      }
      assert(probe && report.hidden)
      const debug = view.webContents.debugger
      debug.attach('1.3')
      const evaluate = async (expression) => {
        const r = await debug.sendCommand('Runtime.evaluate', {
          expression,
          awaitPromise: true,
          returnByValue: true
        })
        assert(!r.exceptionDetails, 'renderer failed')
        return r.result.value
      }
      report.stage = 'ready'
      await evaluate(`new Promise(resolve=>{
        if(document.querySelector('[data-settings-group]'))return resolve(true)
        const observer=new MutationObserver(()=>{if(document.querySelector('[data-settings-group]')){observer.disconnect();resolve(true)}})
        observer.observe(document.body,{childList:true,subtree:true})
      })`)
      if (panel) {
        const status = await panel.invoke('read')
        report.approved = status.approved
        report.plan = status.plan
        report.stale = status.stale
        if (status.video) {
          report.hash = status.hash
          report.stage = 'video'
          report.played = await evaluate(`(async()=>{
            document.querySelector('[data-action=play]').click()
            await new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)))
            const v=document.querySelector('video')
            await v.play()
            await new Promise(r=>v.addEventListener('ended',r,{once:true}))
            const summary=[v.videoWidth,v.videoHeight,v.duration,v.ended]
            await new Promise(r=>{v.addEventListener('seeked',r,{once:true});v.currentTime=1.8})
            return summary
          })()`)
          assert.deepEqual(report.played, [1280, 720, 5, true])
        }
      }
      report.layout = await evaluate(
        `({groups:document.querySelectorAll('[data-settings-group]').length,scrollWidth:document.body.scrollWidth,width:innerWidth,video:!!document.querySelector('video')})`
      )
      assert(report.layout.groups >= 1 && report.layout.scrollWidth <= report.layout.width)
      report.stage = 'screenshot'
      const shot = await debug.sendCommand('Page.captureScreenshot', {
        format: 'png',
        fromSurface: true,
        captureBeyondViewport: true
      })
      assert(shot.data?.length > 512)
      report.stage = 'complete'
      fs.writeFileSync(path.join(profile, 'window.png'), Buffer.from(shot.data, 'base64'), {
        flag: 'wx'
      })
      debug.detach()
      finish(0)
    })
    .catch((e) => {
      report.error = e.code || e.name
      finish(1)
    })
  if (probe) {
    watchdog = setTimeout(() => {
      report.timeout = true
      finish(3)
    }, 24000).unref()
  }
}
