import { useState, useEffect } from 'react'
import { createRoot } from 'react-dom/client'
import { Monitor, CheckCircle2, CircleDashed, CircleAlert, Play, RefreshCw } from 'lucide-react'
import { ProjectSettingsHub } from '@/components/settings/repository/project/ProjectSettingsHub'
import { SettingsGroup } from '@/components/settings/section-layout/SettingsGroup'
import { SettingsRow } from '@/components/settings/form-controls/SettingsFormControls'
import { Button } from '@/components/ui/button'
import { Textarea } from '@/components/ui/textarea'

type Step = {
  name: string
  host: string
  phase: string
  detail: string
  failed: boolean
  done: boolean
}
type Status = {
  source: string
  approved: boolean
  disabled: boolean
  windows: boolean
  running: boolean
  plan?: string
  snapshot?: string
  stale?: boolean
  steps: Step[]
  problem?: string
  canReconcile: boolean
  canCollect: boolean
  tests: number
  video?: string
  hash?: string
  bytes?: number
  message?: string
}
type Op = 'read' | 'allow' | 'revoke' | 'ask' | 'reconcile' | 'collect' | 'cancel'
type Pilot = {
  invoke: (action: Op, arg?: string) => Promise<Status>
  subscribe: (handle: (view: Status) => void) => () => void
}
declare const orcaPilot: Pilot
const pilot = orcaPilot
function Panel({ initial }: { initial: Status }) {
  const [state, setState] = useState(initial)
  const [request, setRequest] = useState('')
  const [busy, setBusy] = useState(false)
  const [notice, setNotice] = useState('')
  const [expanded, setExpanded] = useState(false)
  const [play, setPlay] = useState(false)
  const [lastPlan, setLastPlan] = useState(initial.plan)
  function update(next: Status) {
    if (next.plan !== lastPlan) {
      setPlay(false)
      setLastPlan(next.plan)
    }
    setState(next)
  }
  useEffect(() => pilot.subscribe(setState), [])
  async function act(op: Op) {
    setNotice('')
    setBusy(true)
    try {
      const next = await pilot.invoke(op, op === 'ask' ? request : undefined)
      update(next)
      if (next.message) {
        setNotice(next.message)
      }
    } catch {
      setNotice('暂时无法核实结果。请先查原任务，避免重复提交。')
    } finally {
      setBusy(false)
    }
  }
  const send = state.approved && !state.disabled && !busy && !state.running && !state.canReconcile
  const ok = state.steps.length > 0 && state.steps.every((row) => row.done)
  const body = (
    <>
      <SettingsGroup
        title="跨机执行"
        action={
          <span className="text-xs text-muted-foreground">
            {state.disabled ? '已关闭' : state.approved ? '已绑定' : '未绑定'}
          </span>
        }
      >
        <SettingsRow
          label={state.windows ? 'Windows 执行端' : state.source}
          description={
            state.windows
              ? '由已配对的 Mac 发起合成任务。此窗口不会启动工作进程。'
              : '仅传输样例亮度、DUSK 字样和版本摘要。WSL 编译与合成，Windows 绘制画面。'
          }
          control={
            !state.windows && (
              <Button
                size="sm"
                variant="outline"
                disabled={busy || state.disabled}
                data-action="binding"
                onClick={() => void act(state.approved ? 'revoke' : 'allow')}
              >
                {state.approved ? '撤销绑定' : '绑定样例'}
              </Button>
            )
          }
        />
        {!state.windows && (
          <div className="space-y-3 py-3" data-settings-row="">
            <Textarea
              aria-label="样例需求"
              maxLength={96}
              value={request}
              onChange={(e) => setRequest(e.currentTarget.value)}
              disabled={!send}
              placeholder="把场景调暗，跑测试，过了导出五秒预览。"
            />
            <div className="flex flex-wrap items-center justify-between gap-3">
              <span className="text-settings-detail text-muted-foreground">
                {state.disabled
                  ? '只读模式，可查看已收件的结果。'
                  : !state.approved
                    ? '绑定仅对当前合成项目生效。'
                    : '仅使用当前 Claude Pro 订阅，按次接入。'}
              </span>
              <Button
                size="sm"
                data-action="ask"
                disabled={!send || !request.trim()}
                onClick={() => void act('ask')}
              >
                {busy ? '处理中…' : '提交需求'}
              </Button>
            </div>
          </div>
        )}
      </SettingsGroup>
      {notice && (
        <p className="text-sm" role="status">
          {notice}
        </p>
      )}
      {!state.windows && (
        <SettingsGroup
          title="任务与收件"
          action={
            <Button
              size="sm"
              variant="ghost"
              onClick={() => void act('read')}
              disabled={busy}
              aria-label="刷新状态"
            >
              <RefreshCw /> 刷新
            </Button>
          }
        >
          {!state.plan ? (
            <SettingsRow
              label="暂无任务"
              description="这里会显示实际执行位置和收件版本。"
              control={null}
            />
          ) : (
            <>
              <SettingsRow
                label={
                  state.stale
                    ? '旧快照 · 当前编辑未测试'
                    : ok
                      ? `${state.tests} 项测试通过`
                      : '当前任务'
                }
                description={`版本 ${state.snapshot?.slice(0, 12)} · ${
                  state.stale ? '已过期' : '与当前保存内容一致'
                }`}
                control={
                  <Button size="sm" variant="ghost" onClick={() => setExpanded(!expanded)}>
                    {expanded ? '收起' : '查看编号'}
                  </Button>
                }
              />
              {expanded && (
                <div
                  data-settings-row=""
                  className="space-y-1 py-3 font-mono text-xs select-text break-all"
                >
                  <div>{state.plan}</div>
                  <div>{state.hash}</div>
                </div>
              )}
              {state.steps.map((row) => (
                <div
                  key={row.name}
                  data-settings-row=""
                  className="flex flex-wrap items-center gap-3 py-3 text-sm"
                >
                  {row.done ? (
                    <CheckCircle2 className="size-4" />
                  ) : row.failed ? (
                    <CircleAlert className="size-4" />
                  ) : (
                    <CircleDashed className="size-4" />
                  )}
                  <span>{row.name}</span>
                  <span className="text-muted-foreground">{row.host}</span>
                  <span className="ml-auto text-xs">
                    {row.phase} {row.detail}
                  </span>
                </div>
              ))}
              {state.problem && (
                <div data-settings-row="" role="status" className="space-y-2 py-3 text-sm">
                  <p>{state.problem}</p>
                  {!state.disabled && state.canReconcile && (
                    <div className="flex flex-wrap gap-2">
                      <Button
                        disabled={busy}
                        variant="outline"
                        size="sm"
                        onClick={() => void act('reconcile')}
                      >
                        与原机对账
                      </Button>
                      <Button
                        disabled={busy}
                        variant="ghost"
                        size="sm"
                        onClick={() => void act('cancel')}
                      >
                        请求取消
                      </Button>
                    </div>
                  )}
                  {!state.disabled && state.canCollect && (
                    <Button
                      disabled={busy}
                      variant="outline"
                      size="sm"
                      onClick={() => void act('collect')}
                    >
                      续传原成片
                    </Button>
                  )}
                </div>
              )}
              {state.video && (
                <div data-settings-row="" className="space-y-3 py-3">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="text-sm">
                      Dusk.mp4 · {(Number(state.bytes) / 1048576).toFixed(2)} MiB · 已核验 SHA-256
                    </span>
                    <Button
                      variant="secondary"
                      data-action="play"
                      size="sm"
                      onClick={() => setPlay(!play)}
                    >
                      <Play />
                      {play ? '收起成片' : '播放成片'}
                    </Button>
                  </div>
                  {play && (
                    <video
                      className="w-full rounded-lg"
                      controls
                      playsInline
                      autoPlay
                      muted
                      src={state.video}
                    />
                  )}
                </div>
              )}
            </>
          )}
        </SettingsGroup>
      )}
    </>
  )
  return (
    <div className="settings-view-shell h-full overflow-y-auto bg-background text-foreground">
      <main style={{ maxWidth: 784, margin: '0 auto', padding: 32 }}>
        <div className="mb-6 flex items-center gap-3">
          <Monitor className="size-5" />
          <h1 className="text-lg font-semibold">项目设置 · Dusk</h1>
        </div>
        <ProjectSettingsHub isolatedProject={body} />
      </main>
    </div>
  )
}
const root = createRoot(document.getElementById('root')!)
pilot
  .invoke('read')
  .then((state) => root.render(<Panel initial={state} />))
  .catch(() => root.render(<p role="alert">无法读取试点状态。未发出任务。</p>))
