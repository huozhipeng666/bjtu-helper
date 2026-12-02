/**
 * 考务：一键添加考试信息 —— 复用 MIS 统一认证登录教务系统，
 * 自动抓取本学期考试安排，确认后整表覆盖导入并「自动生成 DDL」。
 *
 * 流程与课表导入完全一致：开 SSO 会话 → 填学号/密码 → 登录 →
 * 拉取考试 → 预览 → 覆盖导入（createDdl=true 时为每场考试建一条高优先级考试任务）。
 * 学号与密码只在本弹窗内存中存在，提交后服务端瞬时使用、不落库。
 *
 * 2026-10 学校换用 sso.bjtu.edu.cn 后**没有验证码**了；未激活的账号会被直接拒绝，
 * 服务端错误文案里会提示"可能未激活"。
 */
import { useState } from 'react'
import {
  importExams, misExams, misLogin,
  type ImportExamsResult, type MisExam
} from '../api'
import Modal from './Modal'
import MisLoginForm, { type MisLoginCredential } from './apps/MisLoginForm'

interface ExamMisImportProps {
  onClose: () => void
  /** 导入成功后回调（刷新课表 / DDL 数据），携带结果便于提示 */
  onImported: (result: ImportExamsResult) => void
}

type Phase = 'form' | 'loggingIn' | 'fetching' | 'preview' | 'importing' | 'done'

export default function ExamMisImport({ onClose, onImported }: ExamMisImportProps) {
  const [phase, setPhase] = useState<Phase>('form')
  /** 登录失败后 +1，让共享登录表单重开一个 SSO 会话 */
  const [refreshToken, setRefreshToken] = useState(0)
  const [profile, setProfile] = useState<{ name: string } | null>(null)
  const [exams, setExams] = useState<MisExam[]>([])
  const [error, setError] = useState('')
  const [result, setResult] = useState<ImportExamsResult | null>(null)
  /* 学号 / 密码与 SSO 会话交给共享的 MisLoginForm；会话留在池里供其他教务应用复用。 */

  /** 由共享登录表单提交：sid 与凭据都由它持有，避免 state 落后一帧提交旧会话 */
  async function handleLogin({ sid, username, password }: MisLoginCredential) {
    setError('')
    setPhase('loggingIn')
    try {
      const p = await misLogin({ sid, username, password })
      setProfile({ name: p.name })
      setPhase('fetching')
      const r = await misExams(sid)
      if (r.exams.length === 0) {
        setError('登录成功，但教务系统暂未公布本学期考试安排（或考试页结构已变化）。可稍后关注教务通知，或用「添加」手动登记考试。')
        setPhase('form')
        return
      }
      setExams(r.exams)
      setPhase('preview')
    } catch (err) {
      setError(err instanceof Error ? err.message : '登录失败，请重试')
      setPhase('form')
      /* 只重开会话，不清空 error —— 否则失败原因又被吞掉 */
      setRefreshToken((t) => t + 1)
    }
  }

  async function handleImport() {
    setPhase('importing')
    setError('')
    try {
      const r = await importExams(exams, true)
      setResult(r)
      setPhase('done')
      onImported(r)
    } catch (err) {
      setError(err instanceof Error ? err.message : '导入失败，请重试')
      setPhase('preview')
    }
  }

  const busy = phase === 'loggingIn' || phase === 'fetching' || phase === 'importing'

  return (
    <Modal
      open
      title="一键添加考试信息"
      onClose={onClose}
      footer={
        <button type="button" className="btn btn-ghost" onClick={onClose} disabled={busy && phase !== 'importing'}>
          {phase === 'done' ? '关闭' : '取消'}
        </button>
      }
    >
      {/* 表单阶段由 MisLoginForm 显示；这里只兜预览/导入阶段 */}
      {error && (phase === 'preview' || phase === 'importing' || phase === 'done') && (
        <div className="form-error" style={{ marginBottom: 10 }}>{error}</div>
      )}

      {(phase === 'form' || phase === 'loggingIn') && (
        <div>
          <p style={{ color: 'var(--text-2)', fontSize: 13, margin: '0 0 12px', lineHeight: 1.7 }}>
            用学号密码自动抓取本学期考试安排，并生成 DDL 提醒。密码不会被保存。
          </p>
          <MisLoginForm
            onLogin={handleLogin}
            submitLabel="登录并抓取考试"
            busyLabel="正在登录…"
            busy={busy}
            error={error}
            refreshToken={refreshToken}
          />
          <ul style={{ color: 'var(--text-2)', fontSize: 12, margin: '14px 0 0', paddingLeft: 18, lineHeight: 1.8 }}>
            <li>导入会覆盖现有考试安排，可先预览核对</li>
          </ul>
        </div>
      )}

      {phase === 'fetching' && (
        <div style={{ textAlign: 'center', padding: '18px 0 10px' }}>
          <p style={{ color: 'var(--text-2)', fontSize: 13, margin: 0 }}>
            {profile?.name ? `已登录（${profile.name}），` : '已登录，'}正在从教务系统抓取考试安排…
          </p>
        </div>
      )}

      {(phase === 'preview' || phase === 'importing' || phase === 'done') && exams.length > 0 && (
        <div>
          <p style={{ color: 'var(--text-2)', fontSize: 13, margin: '0 0 10px' }}>
            共识别 {exams.length} 场考试
            {result && (
              <span style={{ color: 'var(--ok)' }}>
                {' '}· 已导入 {result.imported} 场，自动生成 DDL {result.taskCreated} 条（复用 {result.taskReused} 条）
              </span>
            )}
          </p>
          <div style={{ maxHeight: 300, overflow: 'auto', border: '1px solid var(--border)', borderRadius: 10 }}>
            <table className="period-table">
              <thead>
                <tr>
                  <th>科目</th>
                  <th>日期</th>
                  <th>时间</th>
                  <th>考场</th>
                  <th>座位</th>
                </tr>
              </thead>
              <tbody>
                {exams.map((e, i) => (
                  <tr key={i}>
                    <td>{e.courseName}</td>
                    <td>{e.examDate}</td>
                    <td>{e.startTime || '待定'}{e.endTime ? ` - ${e.endTime}` : ''}</td>
                    <td>{e.location || '—'}</td>
                    <td>{e.seat || '—'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <div style={{ marginTop: 12, display: 'flex', alignItems: 'center', gap: 10 }}>
            <button
              type="button"
              className="btn btn-primary btn-sm"
              onClick={handleImport}
              disabled={phase === 'importing' || phase === 'done'}
            >
              {phase === 'importing' ? '导入中…' : phase === 'done' ? '已完成' : `确认导入并为每场生成 DDL（${exams.length} 场）`}
            </button>
          </div>
        </div>
      )}
    </Modal>
  )
}
