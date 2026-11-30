import { useEffect, useRef, useState, type FormEvent } from 'react'
import {
  buildTaskTypeOptions, isBuiltinTaskType, MAX_TASK_TYPES, MAX_TASK_TYPE_LEN,
  normalizeCustomTaskType, taskTypeLabel
} from '../lib/taskType'
import { buzz } from '../lib/haptics'
import { IconCheck, IconClose, IconPlus } from '../icons'

interface TaskTypePickerProps {
  /** 当前选中的类型值（内置键名如 homework，或自定义标签原文） */
  value: string
  /** 账号级自定义类型池（不含内置三种） */
  custom: readonly string[]
  onChange: (v: string) => void
  /** 新增一个自定义类型：由上层负责持久化。抛错时 picker 把错误文案显示出来 */
  onAddCustom?: (name: string) => Promise<void> | void
  /** 从池子里删掉一个自定义类型（已用它的历史任务不受影响，仍按原标签显示） */
  onRemoveCustom?: (name: string) => Promise<void> | void
}

/**
 * DDL 类型选择器：内置三种 + 用户自定义，全部是 App 自己的 chip，不用 `<select>`。
 *
 * ## 为什么不用 `<select>`
 * 原生 select 在 Android WebView 里同样会弹**系统**列表（或整屏滚轮），
 * 样式完全不受控；而且它天然只能单选、无法承载"新增一个选项"这种动作。
 * chip 这一排还顺手解决了另一件事：三个类型各自一眼可见，不用点开才知道有几类。
 *
 * ## 为什么自定义类型要"立即持久化"，而不是等任务保存时顺带存
 * 用户在表单里加了一个「竞赛」，然后**取消**了这次任务创建 —— 他对"竞赛这个分类
 * 已经建好了"的预期是成立的。若只在保存任务时才登记，取消一次这个分类就白建了，
 * 下次还得重新输。所以点确认就写设置（一次 PUT /api/settings，走的是已有的设置接口）。
 *
 * ## 为什么删除只是"从池子里移除"
 * 已经用「竞赛」记过的历史任务，type 列里仍是「竞赛」。删除池子项不该改写历史数据
 * （那等于批量篡改用户的既有记录），只是以后新建时不再给这个快捷入口。
 * 依旧存活的旧值仍会被 taskTypeLabel 正确显示、也仍能在列表里被筛出来。
 */
export default function TaskTypePicker({
  value, custom, onChange, onAddCustom, onRemoveCustom
}: TaskTypePickerProps) {
  const [adding, setAdding] = useState(false)
  const [draft, setDraft] = useState('')
  const [err, setErr] = useState('')
  const [busy, setBusy] = useState(false)
  const inputRef = useRef<HTMLInputElement>(null)

  /** 当前值不在池子里（比如别处导入的历史任务）时，buildTaskTypeOptions 会把它补进来 */
  const options = buildTaskTypeOptions(custom, value)
  const atLimit = custom.length >= MAX_TASK_TYPES

  useEffect(() => {
    if (adding) inputRef.current?.focus()
  }, [adding])

  function openAdd() {
    if (atLimit) {
      setErr(`自定义类型最多 ${MAX_TASK_TYPES} 个，先删掉一个再新增`)
      setAdding(true)
      return
    }
    setErr('')
    setDraft('')
    setAdding(true)
  }

  async function submitNew(e?: FormEvent) {
    e?.preventDefault()
    const name = normalizeCustomTaskType(draft)
    if (!name) {
      /* 错误文案要说清"为什么不行"，否则用户只能反复试探。
         长度用码点算，与控制台的 MAX_TASK_TYPE_LEN 同口径。 */
      setErr(
        !draft.trim()
          ? '请输入类型名'
          : [...draft.trim()].length > MAX_TASK_TYPE_LEN
            ? `太长了，最多 ${MAX_TASK_TYPE_LEN} 个字`
            : '只能用文字、数字、空格和 - _ · & + / ( )，且不能与「作业/考试/其他」重名'
      )
      return
    }
    if (custom.includes(name)) {
      setErr('这个类型已经有了')
      return
    }
    setBusy(true)
    try {
      await onAddCustom?.(name)
      buzz(10)
      onChange(name)
      setAdding(false)
      setDraft('')
      setErr('')
    } catch (e2) {
      setErr(e2 instanceof Error ? e2.message : '保存类型失败')
    } finally {
      setBusy(false)
    }
  }

  async function remove(name: string) {
    try {
      await onRemoveCustom?.(name)
      /* 删掉的正好是当前选中项：退回「其他」，避免表单上留着一个池子里已不存在的值 */
      if (name === value) onChange('other')
    } catch (e) {
      setErr(e instanceof Error ? e.message : '删除失败')
    }
  }

  return (
    <div className="type-picker">
      <div className="type-chips" role="radiogroup" aria-label="任务类型">
        {options.map((o) => {
          const builtin = isBuiltinTaskType(o.value)
          const active = o.value === value
          return (
            <span key={o.value} className={`type-chip-wrap${active ? ' active' : ''}`}>
              <button
                type="button"
                role="radio"
                aria-checked={active}
                className={`type-chip${active ? ' active' : ''}`}
                onClick={() => {
                  buzz(6)
                  onChange(o.value)
                }}
              >
                {builtin ? taskTypeLabel(o.value) : o.label}
                {active && <IconCheck size={13} />}
              </button>
              {/* 删入口只给自定义项：内置三种是数据契约的一部分（存量库、导入脚本、通知文案
                  都按这几个键分支），不给删。 */}
              {!builtin && onRemoveCustom && (
                <button
                  type="button"
                  className="type-chip-x"
                  aria-label={`删除类型「${o.label}」`}
                  onClick={() => void remove(o.value)}
                >
                  <IconClose size={11} />
                </button>
              )}
            </span>
          )
        })}
        {!adding && (
          <button type="button" className="type-chip type-chip-add" onClick={openAdd}>
            <IconPlus size={13} />
            自定义
          </button>
        )}
      </div>

      {/* ⚠️ 这一行必须是 <div>，**不能**是 <form>。
          TaskTypePicker 永远渲染在 TaskForm 的 <form id="task-form"> 内部，
          而 HTML 规范禁止 form 嵌套：解析器遇到内层 <form> 会**直接丢弃它的开始标签**
          （不报错、控制台无任何提示）。后果是内层那个 type="submit" 的「添加」按钮
          被认成外层 task-form 的提交按钮 —— 用户点「添加」，实际触发的是保存任务，
          整个弹窗随之关闭、刚输入的类型名丢失。实测复现过这个症状。
          所以这里用 div + 按钮手动调用 submitNew，回车由 input 的 onKeyDown 兜住。 */}
      {adding && (
        <div className="type-add-row">
          <input
            ref={inputRef}
            className="input"
            value={draft}
            maxLength={MAX_TASK_TYPE_LEN * 2 /* 允许输入阶段略放宽，超长由校验提示，别让输入框硬截断 */}
            placeholder="如：竞赛 / 实验报告 / 报销"
            onChange={(e) => {
              setDraft(e.target.value)
              setErr('')
            }}
            onKeyDown={(e) => {
              /* Esc 只收起这一行输入，不冒泡去关外层 Modal —— 用户只是想放弃加类型。
                 Enter 手动提交（因为不再是 form，拿不到浏览器的隐式提交）。 */
              if (e.key === 'Escape') {
                e.stopPropagation()
                setAdding(false)
                setErr('')
              } else if (e.key === 'Enter') {
                e.preventDefault()
                void submitNew()
              }
            }}
          />
          <button
            type="button"
            className="btn btn-primary btn-sm"
            disabled={busy}
            onClick={() => void submitNew()}
          >
            {busy ? '…' : '添加'}
          </button>
          <button
            type="button"
            className="btn btn-ghost btn-sm"
            onClick={() => {
              setAdding(false)
              setErr('')
            }}
          >
            取消
          </button>
        </div>
      )}

      {err && <p className="form-error">{err}</p>}
    </div>
  )
}
