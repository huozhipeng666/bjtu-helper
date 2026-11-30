import { useCallback, useEffect, useId, useMemo, useState, type FormEvent } from 'react'
import type { Course, Semester, Settings, Task } from '../types'
import { createTask, createTasksBatch, getCourses, getSettings, updateSettings, updateTask } from '../api'
import { toISODate, weekdayCN } from '../lib/date'
import { normalizeTaskTypeList, taskTypeLabel, MAX_TASK_TYPES } from '../lib/taskType'
import { appendChecklistItems, CHECKLIST_TEMPLATES } from '../lib/taskChecklist'
import { buildWeekRange, expandWeeklyTaskDates, formatBatchTaskTitle, resolveWeekDate } from '../lib/weekDate'
import {
  addTaskToCalendar, hasNativeCalendarBridge, isTaskInCalendar,
  markTaskInCalendar, readTaskCalendarPref, writeTaskCalendarPref
} from '../lib/calendarBridge'
import Modal from './Modal'
import DatePicker from './DatePicker'
import TimePicker from './TimePicker'
import TaskTypePicker from './TaskTypePicker'
import CoursePicker from './CoursePicker'

interface TaskFormProps {
  settings?: Settings | null
  initial: Task | null
  onSaved: () => void
  onClose: () => void
  /** 用于提示「是否已写进系统日历」 */
  onToast?: (msg: string) => void
}

const WEEKDAY_CHOICES = [1, 2, 3, 4, 5, 6, 7] as const

export default function TaskForm({ settings, initial, onSaved, onClose, onToast }: TaskFormProps) {
  /** label 与输入框的关联 id 前缀：新建/编辑各挂一份时固定 id 会重复，用 useId 保证唯一 */
  const uid = useId()
  const editing = !!initial
  /* 只有原生 WebView 壳才具备「写系统日历」的能力。
     网页端受沙箱限制拿不到日历权限，显示这个开关只会误导，所以直接隐藏。 */
  const nativeCalendar = hasNativeCalendarBridge()
  /** 编辑时这条是否已经在系统日历里（本地标记）—— 在的话保存后自动按新时间更新 */
  const wasInCalendar = editing && initial ? isTaskInCalendar(initial.id) : false
  /**
   * 新建时是否顺手写进系统日历；默认沿用上次选择（存在 localStorage）。
   * 编辑态默认不勾：只有用户明确要加，或这条本来就在日历里（走自动更新）时才写。
   */
  const [addToCalendar, setAddToCalendar] = useState(() => (editing ? false : nativeCalendar && readTaskCalendarPref()))
  /** 保存时是否要把这条 DDL 写/更新到系统日历 */
  const syncCalendar = nativeCalendar && (wasInCalendar || addToCalendar)
  const [courses, setCourses] = useState<Course[]>([])
  /**
   * 账号级自定义类型池。
   *
   * 为什么在这里单独拉一次 /api/settings，而不是让 App 透传 settings 下来：
   * ① TaskForm 是懒加载 chunk，打开频率远低于页面渲染；这一次请求在弹窗出现的
   *    那一瞬发出去，用户还在填标题，完全不阻塞。若由 App 透传，App 就得为了让
   *    一个弹窗能新增类型而常驻保存 settings，反而是更大的耦合。
   * ② 失败时降级为空池（只显示内置三种 + 当前值），表单仍然可用 —— 加类型是增强功能，
   *    不能因为它挂了导致用户连 DDL 都建不了。
   */
  const [customTypes, setCustomTypes] = useState<string[]>([])
  const [title, setTitle] = useState(initial?.title ?? '')
  const [type, setType] = useState<string>(initial?.type ?? 'homework')
  const [courseId, setCourseId] = useState<string>(initial?.courseId ? String(initial.courseId) : '')
  const [dueDate, setDueDate] = useState(initial?.dueDate ?? toISODate(new Date()))
  const [dueTime, setDueTime] = useState(initial?.dueTime ?? '23:59')
  const [priority, setPriority] = useState<Task['priority']>(initial?.priority ?? 'medium')
  const [notes, setNotes] = useState(initial?.notes ?? '')
  const [stepDraft, setStepDraft] = useState('')
  const [semester, setSemester] = useState<Semester | null>(settings?.semester ?? null)
  /** 新建模式支持切换「按教学周批量生成」 */
  const [batchMode, setBatchMode] = useState(false)
  const [batchWeekday, setBatchWeekday] = useState<number>(() => {
    const d = new Date().getDay()
    return d === 0 ? 7 : d
  })
  const [batchWeeks, setBatchWeeks] = useState<number[]>(() => buildWeekRange(1, Math.min(16, settings?.semester?.totalWeeks ?? 16), 1))
  const [withWeekPrefix, setWithWeekPrefix] = useState(true)
  const [error, setError] = useState('')
  /**
   * 这条错误归哪个字段（只服务 aria-invalid / aria-describedby）。
   *
   * 为什么不挂到整张表单的所有输入上：错误只有一句话，挂上去读屏会在每个框上
   * 重复念同一句，比不挂更吵；而且用户重进表单时听到的是一条与他无关的旧错误。
   * 空串 = 不属于某个具体框（保存失败等服务端错误），只靠容器的 role="alert" 播报。
   */
  const [errorField, setErrorField] = useState<'' | 'title' | 'dueDate'>('')
  const [submitting, setSubmitting] = useState(false)
  /** 错误文案节点的 id：出错的输入框用 aria-describedby 指向它 */
  const errId = `${uid}-err`

  /** 报错唯一入口：文案与归属必须一起设/一起清，分两处写迟早会漏一个（见 errorField 注释） */
  function fail(field: '' | 'title' | 'dueDate', msg: string) {
    setErrorField(field)
    setError(msg)
  }

  useEffect(() => {
    getCourses()
      .then(setCourses)
      .catch(() => setCourses([]))
  }, [])

  useEffect(() => {
    getSettings()
      .then((s) => {
        setCustomTypes(normalizeTaskTypeList(s.taskTypes))
        setSemester(s.semester)
      })
      .catch(() => setCustomTypes([]))
  }, [])

  const maxWeek = Math.max(1, Math.min(60, semester?.totalWeeks ?? 16))

  const weekResolutions = useMemo(() => {
    if (!semester) return []
    return Array.from({ length: maxWeek }, (_, i) => resolveWeekDate(semester, i + 1, batchWeekday))
  }, [semester, maxWeek, batchWeekday])

  const batchTargets = useMemo(() => {
    if (!semester || !batchMode) return []
    return expandWeeklyTaskDates(semester, batchWeeks, batchWeekday, true)
  }, [semester, batchMode, batchWeeks, batchWeekday])

  const skippedHolidayWeeks = useMemo(() => {
    if (!semester || !batchMode) return []
    return batchWeeks
      .filter((w) => weekResolutions[w - 1]?.isHoliday)
      .sort((a, b) => a - b)
  }, [semester, batchMode, batchWeeks, weekResolutions])

  function addStepDraft() {
    const text = stepDraft.trim()
    if (!text) return
    setNotes((prev) => appendChecklistItems(prev, [text]))
    setStepDraft('')
  }

  function applyWeekPreset(kind: 'all' | 'odd' | 'even' | 'first8' | 'last8') {
    const half = Math.min(8, maxWeek)
    if (kind === 'all') setBatchWeeks(buildWeekRange(1, maxWeek, 1))
    else if (kind === 'odd') setBatchWeeks(buildWeekRange(1, maxWeek, 2))
    else if (kind === 'even') setBatchWeeks(buildWeekRange(2, maxWeek, 2))
    else if (kind === 'first8') setBatchWeeks(buildWeekRange(1, half, 1))
    else setBatchWeeks(buildWeekRange(Math.max(1, maxWeek - half + 1), maxWeek, 1))
  }

  function toggleBatchWeek(w: number) {
    setBatchWeeks((prev) => (prev.includes(w) ? prev.filter((x) => x !== w) : [...prev, w].sort((a, b) => a - b)))
  }

  /**
   * 把类型池写回服务端。
   *
   * 为什么要「先算出完整数组再 PUT 整个 taskTypes」，而不是指望服务端做增量追加：
   * 服务端 append 的接口在"删除"这一步无能为力；统一成"前端算出目标列表、整块覆盖"，
   * 增与删就是同一段代码，也不会出现两份池子先删后加的顺序分歧。
   * 服务端仍会再归一化一遍（长度/字符集/去重/上限），所以这里不做防御性裁剪。
   */
  const persistTypes = useCallback(async (next: string[]) => {
    const saved = await updateSettings({ taskTypes: next })
    setCustomTypes(normalizeTaskTypeList(saved.taskTypes))
  }, [])

  async function addCustomType(name: string) {
    if (customTypes.includes(name)) return
    if (customTypes.length >= MAX_TASK_TYPES) throw new Error(`自定义类型最多 ${MAX_TASK_TYPES} 个`)
    await persistTypes([...customTypes, name])
  }

  async function removeCustomType(name: string) {
    await persistTypes(customTypes.filter((t) => t !== name))
  }

  async function handleSubmit(e: FormEvent) {
    e.preventDefault()
    fail('', '')
    if (!title.trim()) {
      fail('title', '请填写任务标题')
      return
    }
    if (!editing && batchMode) {
      if (batchTargets.length === 0) {
        fail('', '请至少选择一个非放假教学周')
        return
      }
      if (batchTargets.length > 30) {
        fail('', '单次最多批量创建 30 条任务，请精简所选周次')
        return
      }
      setSubmitting(true)
      try {
        const items = batchTargets.map((tg) => ({
          title: formatBatchTaskTitle(title, tg.week, withWeekPrefix),
          type,
          courseId: courseId === '' ? null : Number(courseId),
          dueDate: tg.dueDate,
          dueTime: dueTime || '',
          priority,
          notes: notes.trim()
        }))
        const created = await createTasksBatch(items)
        if (syncCalendar && created.length <= 3) {
          for (const item of created) {
            const r = addTaskToCalendar(item)
            if (r.ok) markTaskInCalendar(item.id)
          }
        }
        onToast?.(`已批量创建 ${created.length} 条 DDL`)
        onSaved()
        onClose()
      } catch (err) {
        fail('', err instanceof Error ? err.message : '批量保存失败')
      } finally {
        setSubmitting(false)
      }
      return
    }
    if (!dueDate) {
      fail('dueDate', '请选择截止日期')
      return
    }
    setSubmitting(true)
    try {
      const body = {
        title: title.trim(),
        type,
        courseId: courseId === '' ? null : Number(courseId),
        dueDate,
        dueTime: dueTime || '',
        priority,
        notes: notes.trim()
      }
      let saved: Task
      if (initial) saved = await updateTask(initial.id, body)
      else saved = await createTask(body)

      /* 勾了「加入系统日历提醒」：把这一条写成日历事件（编辑时是更新那一条）。
         原生侧按任务 id 去重，所以新建/编辑反复保存都只对应日历里的一个事件。
         没授权时 App 会自己弹系统授权框，事件先排队，用户点「允许」后自动补写。 */
      if (syncCalendar) {
        const r = addTaskToCalendar(saved)
        if (r.ok) {
          markTaskInCalendar(saved.id)
          onToast?.(r.status === 'updated' ? '已更新系统日历提醒' : '已加入系统日历提醒')
        } else if (r.status === 'pending') {
          onToast?.('已弹出日历授权框：点「允许」后这条 DDL 会自动写进日历')
        } else if (r.status === 'blocked') {
          onToast?.('日历权限被拒绝：请在系统设置里为「交大小助手」打开日历权限')
        } else {
          onToast?.(`日历提醒写入失败：${r.message}`)
        }
      }

      onSaved()
      onClose()
    } catch (err) {
      /* 服务端错误不猜归属：可能是标题重复、课程已被删等，跟哪个框都没确定关系 */
      fail('', err instanceof Error ? err.message : '保存失败')
    } finally {
      setSubmitting(false)
    }
  }

  return (
    <Modal
      open
      title={editing ? '编辑任务' : '添加任务'}
      onClose={onClose}
      footer={
        <>
          <button type="button" className="btn btn-ghost" onClick={onClose}>
            取消
          </button>
          <button type="submit" form="task-form" className="btn btn-primary" disabled={submitting}>
            {submitting ? '保存中…' : '保存'}
          </button>
        </>
      }
    >
      <form id="task-form" onSubmit={handleSubmit}>
        {error && <div className="form-error" role="alert" id={errId}>{error}</div>}
        <div className="field">
          <label htmlFor={`${uid}-title`}>
            标题<span className="required">*</span>
          </label>
          <input
            id={`${uid}-title`}
            className="input"
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            placeholder="如：高数作业 P45 第1-12题"
            autoFocus
            aria-invalid={errorField === 'title' ? true : undefined}
            aria-describedby={errorField === 'title' ? errId : undefined}
          />
        </div>

        {/* 类型：内置三种 + 自定义 chip，替换原来的 <select>。
            编辑一条类型已被删出池子的老任务时，TaskTypePicker 会把当前值补进选项，
            所以这里不会出现"打开表单看不到自己这条的类型"。 */}
        <div className="field">
          <label>类型</label>
          <TaskTypePicker
            value={type}
            custom={customTypes}
            onChange={setType}
            onAddCustom={addCustomType}
            onRemoveCustom={removeCustomType}
          />
        </div>

        <div className="field">
          <label htmlFor={`${uid}-course`}>关联课程</label>
          <CoursePicker id={`${uid}-course`} value={courseId} courses={courses} onChange={setCourseId} />
        </div>

        {!editing && semester && (
          <div className="field">
            <label>创建方式</label>
            <div className="chips" role="radiogroup" aria-label="创建方式">
              <button
                type="button"
                role="radio"
                aria-checked={!batchMode}
                className={`chip${!batchMode ? ' active' : ''}`}
                onClick={() => setBatchMode(false)}
              >
                单次截止
              </button>
              <button
                type="button"
                role="radio"
                aria-checked={batchMode}
                className={`chip${batchMode ? ' active' : ''}`}
                onClick={() => setBatchMode(true)}
              >
                按教学周批量生成
              </button>
            </div>
          </div>
        )}

        {!editing && batchMode && semester ? (
          <>
            <div className="field">
              <label>每周截止日</label>
              <div className="chips" role="radiogroup" aria-label="每周截止日">
                {WEEKDAY_CHOICES.map((d) => (
                  <button
                    key={d}
                    type="button"
                    role="radio"
                    aria-checked={batchWeekday === d}
                    className={`chip${batchWeekday === d ? ' active' : ''}`}
                    onClick={() => setBatchWeekday(d)}
                  >
                    {weekdayCN(d)}
                  </button>
                ))}
              </div>
            </div>
            <div className="field">
              <label>
                选择教学周<span className="required">*</span>
              </label>
              <div className="week-presets">
                <button type="button" onClick={() => applyWeekPreset('all')}>全学期</button>
                <button type="button" onClick={() => applyWeekPreset('odd')}>单周</button>
                <button type="button" onClick={() => applyWeekPreset('even')}>双周</button>
                <button type="button" onClick={() => applyWeekPreset('first8')}>前 8 周</button>
                <button type="button" onClick={() => applyWeekPreset('last8')}>后 8 周</button>
              </div>
              <div className="week-grid" role="group" aria-label="批量生成教学周">
                {weekResolutions.map((wr) => (
                  <button
                    key={wr.week}
                    type="button"
                    className={`week-chip${batchWeeks.includes(wr.week) ? ' selected' : ''}${wr.isHoliday ? ' is-holiday' : ''}`}
                    onClick={() => toggleBatchWeek(wr.week)}
                    aria-pressed={batchWeeks.includes(wr.week)}
                    title={wr.isHoliday ? `第 ${wr.week} 周为无课/放假周，生成时将自动跳过` : `第 ${wr.week} 周 · ${wr.dueDate}`}
                  >
                    {wr.week}
                    {wr.isHoliday ? '假' : ''}
                  </button>
                ))}
              </div>
              <div className="week-summary">
                {batchTargets.length > 0
                  ? `将生成 ${batchTargets.length} 条：${batchTargets
                      .slice(0, 4)
                      .map((t) => `第${t.week}周(${t.dueDate.slice(5)})`)
                      .join('、')}${batchTargets.length > 4 ? ` 等 ${batchTargets.length} 个日期` : ''}`
                  : '请至少选择一个有课教学周'}
                {skippedHolidayWeeks.length > 0 && ` · 已自动跳过放假周：第 ${skippedHolidayWeeks.join('、')} 周`}
              </div>
              <label className="batch-prefix-toggle">
                <input
                  type="checkbox"
                  checked={withWeekPrefix}
                  onChange={(e) => setWithWeekPrefix(e.target.checked)}
                />
                <span>标题自动加周次前缀（或手动在标题写 {'{w}'} 占位）</span>
              </label>
            </div>
          </>
        ) : (
          /* 日期与时间拆成两行（原先是 form-row 并排）。
              并排时日期选择器在 375px 屏上只剩一半宽度，展开的月历每格不到 40px，
              必然点错；现在日期占满一行、时间跟着占满一行，两块的展开面板都有完整宽度。 */
          <div
            className="field"
            /* 截止日期不是原生 input，而是 DatePicker 内部的触发按钮，且那个组件不在本次改动范围内，
               没法直接给它挂 aria-* —— 于是把整组（标签 + 选择器）包成 role=group，
               让 aria-invalid / aria-describedby 挂在"截止日期"这个整体上，读屏同样能关联到错误文案。 */
            role="group"
            aria-label="截止日期"
            aria-invalid={errorField === 'dueDate' ? true : undefined}
            aria-describedby={errorField === 'dueDate' ? errId : undefined}
          >
            <label htmlFor={`${uid}-due-date`}>
              截止日期<span className="required">*</span>
            </label>
            <DatePicker id={`${uid}-due-date`} value={dueDate} onChange={setDueDate} />
          </div>
        )}
        <div className="field">
          <label htmlFor={`${uid}-due-time`}>截止时间</label>
          <TimePicker id={`${uid}-due-time`} value={dueTime} onChange={setDueTime} />
          {/* 说明当前这条会按什么口径算截止：空时间在服务端是"只按日期"，通知按当天结束算。
              不写这句，用户会以为不填时间就没有提醒了。 */}
          <p className="field-hint">
            {batchMode && !editing
              ? dueTime
                ? `每条均在对应日期 ${dueTime} 截止`
                : '不设具体时间：每条均按当天结束（23:59）算截止'
              : dueTime
                ? `将在 ${dueDate} ${dueTime} 截止`
                : '不设具体时间：按当天结束（23:59）算截止'}
            {type !== 'homework' && ` · 类型：${taskTypeLabel(type)}`}
          </p>
        </div>

        {/* 优先级同样从 <select> 换成 chip。理由和类型一致：表单里的 select 在
            Android WebView 中点开会弹系统列表，样式不受控、和深色主题对不上。
            只有三档、且都是短词，chip 一排点中比"点开→选→收"少一次交互。
            关联课程仍保留 select：那是随课程表增长的可变长列表，
            用 chip 铺开会把表单挤爆，属于另一个设计问题，不在本次范围内。 */}
        <div className="field">
          <label>优先级</label>
          <div className="chips" role="radiogroup" aria-label="优先级">
            {([
              ['high', '高'],
              ['medium', '中'],
              ['low', '低']
            ] as const).map(([v, label]) => (
              <button
                key={v}
                type="button"
                role="radio"
                aria-checked={priority === v}
                className={`chip${priority === v ? ' active' : ''}`}
                onClick={() => setPriority(v)}
              >
                {label}
              </button>
            ))}
          </div>
        </div>
        <div className="field">
          <label htmlFor={`${uid}-notes`}>备注与执行步骤</label>
          <div className="checklist-tools">
            <div className="checklist-add-row">
              <input
                type="text"
                className="input"
                value={stepDraft}
                onChange={(e) => setStepDraft(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    e.preventDefault()
                    addStepDraft()
                  }
                }}
                placeholder="输入一个子步骤，如：预习实验原理"
                aria-label="新增子步骤"
              />
              <button type="button" className="btn btn-soft btn-sm" onClick={addStepDraft}>
                ＋ 步骤
              </button>
            </div>
            <div className="checklist-templates">
              {CHECKLIST_TEMPLATES.map((tpl) => (
                <button
                  key={tpl.label}
                  type="button"
                  className="mini-btn"
                  onClick={() => setNotes((prev) => appendChecklistItems(prev, tpl.steps))}
                >
                  ＋ {tpl.label}
                </button>
              ))}
            </div>
          </div>
          <textarea
            id={`${uid}-notes`}
            className="textarea"
            value={notes}
            onChange={(e) => setNotes(e.target.value)}
            placeholder="选填；以「- [ ] 步骤」开头的行会在详情页显示为可勾选清单"
          />
        </div>

        {/* 日历提醒（仅原生壳）：勾了就顺手把这条 DDL 写进手机系统日历，
            系统会在截止时间前提醒，App 不在前台也能收到。选择会被记住，下次默认沿用。
            编辑态：已经在日历里的那条不给勾选框（桥没有删除能力，取消勾选也删不掉），
            改成一句说明——保存时会自动按新的截止时间更新。 */}
        {nativeCalendar && !editing && batchMode && batchTargets.length > 3 ? (
          <p className="cal-note">
            本次将批量生成 {batchTargets.length} 条任务：建议前往「我的 → 日历订阅」使用一次订阅，避免连续弹窗写入系统日历。
          </p>
        ) : (
          nativeCalendar &&
          !editing && (
            <label className="cal-toggle">
              <input
                type="checkbox"
                checked={addToCalendar}
                onChange={(e) => {
                  setAddToCalendar(e.target.checked)
                  writeTaskCalendarPref(e.target.checked) // 记住选择，之后不必每次手动改
                }}
              />
              <span>
                <b>加入系统日历提醒</b>
                <em>
                  保存后由 App 申请日历权限，并在手机日历里为这条 DDL 创建一个事件：有截止时间就提前 2 小时提醒，
                  只有日期则当天 00:00 起提前 12 小时提醒。
                </em>
              </span>
            </label>
          )
        )}
        {nativeCalendar && editing && wasInCalendar && (
          <p className="cal-note">这条 DDL 已在系统日历里：保存后会按新的截止时间更新那一条提醒。</p>
        )}
        {nativeCalendar && editing && !wasInCalendar && (
          <label className="cal-toggle">
            <input type="checkbox" checked={addToCalendar} onChange={(e) => setAddToCalendar(e.target.checked)} />
            <span>
              <b>加入系统日历提醒</b>
              <em>保存后由 App 申请日历权限，为这条 DDL 在手机日历里建一个带提醒的事件。</em>
            </span>
          </label>
        )}
      </form>
    </Modal>
  )
}
