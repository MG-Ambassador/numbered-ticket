// アカウント管理（accounts.manage: システム管理者・運営責任者）。明学の質問箱の「担当者管理」と同じ操作:
// 作成（仮パスワードは一度だけ表示）・再発行・利用停止・再開・ロール変更
import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { OPERATOR_ROLES, ROLE_LABELS, ROLE_LEVELS, manageableRoles, normalizeLoginId, type CreateOperatorResponse, type OperatorActionResponse, type OperatorRole, type OperatorSummary, type UpdateOperatorResponse } from '@nt/shared';
import { errorMessage } from '../lib/api';
import { Loading, Notice } from '../ui';
import { Card } from './Card';
import { useConfirm } from './Confirm';
import { AIcon } from './AIcon';
import type { AdminSession } from './session';
import { usePhone } from './usePhone';

/** ロールの説明（強い順）。できることはサーバーの roles.ts が正本 */
const ROLE_CARDS: { role: OperatorRole; can: string }[] = [
  { role: 'developer', can: 'すべての操作と、全員のアカウント管理。' },
  { role: 'owner', can: '担当者のできることに加えて、ごみ箱を空にする・担当者のアカウント管理。' },
  { role: 'member', can: 'ファイルの作成と設定、ブース・コード、開場と閉場、本部 PC での列の操作。' },
];

/** 自分の ID を変えたとき、ログイン画面に案内と新しい ID を引き継ぐ（sessionStorage） */
export const RELOGIN_KEY = 'adm-relogin-id';

export function OperatorManager({ session, onSignOut }: { session: AdminSession; onSignOut: () => void }) {
  const [list, setList] = useState<OperatorSummary[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [issued, setIssued] = useState<{ title: string; loginId: string; password: string } | null>(null);
  const [editing, setEditing] = useState<OperatorSummary | null>(null);
  /** 自分の ID を変えた。メッセージを出してからログアウトする */
  const { confirm, element } = useConfirm();
  const allowed = manageableRoles(session.identity.role);
  const phone = usePhone();
  /** スマホ: 行を押すと開く操作のシート（運営ID） */
  const [sheetId, setSheetId] = useState<string | null>(null);
  /** スマホ: 「アカウントを追加」のシート */
  const [adding, setAdding] = useState(false);

  const load = useCallback(async () => {
    try {
      setList(await session.api<OperatorSummary[]>({ op: 'listOperators' }));
      setError(null);
    } catch (e) {
      setError(errorMessage(e));
    }
  }, [session]);

  useEffect(() => {
    void load();
  }, [load]);

  async function act<T>(fn: () => Promise<T>): Promise<T | null> {
    setError(null);
    try {
      const res = await fn();
      await load();
      return res;
    } catch (e) {
      setError(errorMessage(e));
      return null;
    }
  }

  function action(o: OperatorSummary, kind: 'reset' | 'disable' | 'enable') {
    const label = { reset: '仮パスワードを再発行', disable: '利用を停止', enable: '利用を再開' }[kind];
    confirm({
      title: `${o.displayName}（${o.loginId}）の${label}しますか`,
      body:
        kind === 'enable'
          ? '再開しても、いまのパスワードで入れます。'
          : kind === 'reset'
            ? '新しい仮パスワードを一度だけ表示します。この人のいまのログインはすぐに無効になり、次のログインでパスワードの変更が必要になります。'
            : 'この人のいまのログインはすぐに無効になり、再開するまで入れません。',
      confirmLabel: label,
      danger: kind !== 'enable',
      run: async () => {
        const res = await act(() => session.api<OperatorActionResponse>({ op: 'operatorAction', loginId: o.loginId, action: kind }));
        if (res?.temporaryPassword) setIssued({ title: '仮パスワードを再発行しました', loginId: o.loginId, password: res.temporaryPassword });
      },
    });
  }

  function changeRole(o: OperatorSummary, role: OperatorRole) {
    if (role === o.role) return;
    confirm({
      title: `${o.displayName}（${o.loginId}）を「${ROLE_LABELS[role]}」にしますか`,
      body: 'この人のいまのログインはすぐに無効になり、新しいロールで入り直してもらいます。',
      confirmLabel: '変更する',
      run: async () => {
        await act(() => session.api({ op: 'setOperatorRole', loginId: o.loginId, role }));
      },
    });
  }

  async function saveEdit(o: OperatorSummary, newLoginId: string, displayName: string): Promise<boolean> {
    const mine = o.loginId === session.identity.loginId;
    const res = await act(() =>
      session.api<UpdateOperatorResponse>({
        op: 'updateOperator',
        loginId: o.loginId,
        ...(newLoginId !== o.loginId ? { newLoginId } : {}),
        ...(displayName !== o.displayName ? { displayName } : {}),
      }),
    );
    if (!res) return false;
    if (mine && res.idChanged) {
      // 自分の旧 ID のログインはもう無効。ほかの通信が先に期限切れでログアウトさせても伝わるよう、
      // 案内はログイン画面に引き継いでから自分でログアウトする
      sessionStorage.setItem(RELOGIN_KEY, res.loginId);
      onSignOut();
    }
    else if (mine) session.updateIdentity({ displayName: res.displayName });
    return true;
  }

  return (
    <>
    {element}
    {editing && <EditSheet o={editing} mine={editing.loginId === session.identity.loginId} onSave={saveEdit} onClose={() => setEditing(null)} />}
    <Card title="運営アカウント" aside={list ? `${list.length}件` : undefined} bodyless>
      <div className="stack-y" style={{ padding: 24 }}>
      <p className="small p">
        運営ID＋パスワードでログインするアカウントです。ロールは3段階で、数字が大きいほど強い権限です。学生スタッフ・教員スタッフはスタッフコードで入る別の画面を使い、管理画面には入りません。
      </p>
      <div className="roles">
        {ROLE_CARDS.map((r) => (
          <div key={r.role} className={`rcard${r.role === session.identity.role ? ' mine' : ''}`}>
            <span className="ls soft">LEVEL {ROLE_LEVELS[r.role]}</span>
            <span className="tm">{ROLE_LABELS[r.role]}</span>
            <span className="bm">{r.can}</span>
            {r.role === session.identity.role && <span className="lm">あなたのロール</span>}
          </div>
        ))}
      </div>
      {error && (
        <Notice kind="danger" icon="alert" onClose={() => setError(null)}>
          {error}
        </Notice>
      )}
      {issued && (
        <Notice kind="warn" icon="alert" onClose={() => setIssued(null)}>
          <strong>{issued.title}</strong>（運営ID: {issued.loginId}）
          <div className="memo num tm" style={{ overflowWrap: 'anywhere', margin: '8px 0' }}>
            {issued.password}
          </div>
          この画面を閉じると二度と表示されません。本人に直接伝えてください。初回のログインでパスワードを変えてもらいます。
        </Notice>
      )}

      {list === null && !error && <Loading />}
      </div>
      {list && phone && (
        <ul className="olist">
          {list.map((o) => {
            const mine = o.loginId === session.identity.loginId;
            const manageable = !mine && allowed.includes(o.role);
            const open = manageable || mine;
            return (
              <li key={o.loginId}>
                <button className="orow" disabled={!open} onClick={() => setSheetId(o.loginId)} aria-label={`${o.displayName}（${o.loginId}）${open ? 'の操作' : ''}`}>
                  <span className="av" aria-hidden="true">
                    {o.displayName.charAt(0)}
                  </span>
                  <span className="otx">
                    <span className="ll">
                      {o.displayName}
                      {mine && '（自分）'}
                    </span>
                    <span className="lm soft">
                      {o.loginId}・{ROLE_LABELS[o.role]}
                    </span>
                  </span>
                  <span className={`tag ${o.active ? (o.mustChange ? 'change' : 'ok') : ''}`}>{o.active ? (o.mustChange ? '仮パスワード' : '有効') : '停止中'}</span>
                  {open && <AIcon name="chev" />}
                </button>
              </li>
            );
          })}
        </ul>
      )}
      {list && !phone && (
        <div className="scroll">
          <table className="stack compact">
            <thead>
              <tr>
                <th scope="col">運営ID</th>
                <th scope="col">名前</th>
                <th scope="col">ロール</th>
                <th scope="col">状態</th>
                <th scope="col">操作</th>
              </tr>
            </thead>
            <tbody>
              {list.map((o) => {
                const mine = o.loginId === session.identity.loginId;
                const manageable = !mine && allowed.includes(o.role);
                return (
                  <tr key={o.loginId}>
                    <td data-l="運営ID">
                      <span>
                        {o.loginId}
                        {mine && <span className="small">（自分）</span>}
                      </span>
                    </td>
                    <td data-l="名前">{o.displayName}</td>
                    <td data-l="ロール">
                      {manageable ? (
                        <select className="sel compact" aria-label={`${o.loginId} のロール`} value={o.role} onChange={(e) => changeRole(o, e.target.value as OperatorRole)}>
                          {OPERATOR_ROLES.filter((r) => allowed.includes(r) || r === o.role).map((r) => (
                            <option key={r} value={r} disabled={!allowed.includes(r)}>
                              {ROLE_LABELS[r]}
                            </option>
                          ))}
                        </select>
                      ) : (
                        ROLE_LABELS[o.role]
                      )}
                    </td>
                    <td data-l="状態">
                      <span className={`tag ${o.active ? (o.mustChange ? 'change' : 'ok') : ''}`}>{o.active ? (o.mustChange ? '仮パスワード（未変更）' : '有効') : '停止中'}</span>
                    </td>
                    <td data-l="操作">
                      {manageable || mine ? (
                        <span className="row" style={{ flexWrap: 'wrap', gap: 4 }}>
                          <button className="quiet" onClick={() => setEditing(o)}>
                            編集
                          </button>
                          {manageable && (
                            <>
                          <button className="quiet" onClick={() => action(o, 'reset')}>
                            再発行
                          </button>
                          {o.active ? (
                            <button className="quiet" onClick={() => action(o, 'disable')}>
                              停止
                            </button>
                          ) : (
                            <button className="quiet" onClick={() => action(o, 'enable')}>
                              再開
                            </button>
                          )}
                            </>
                          )}
                        </span>
                      ) : (
                        <span className="small">－</span>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}

    </Card>
      {phone && sheetId && list && (() => {
        const o = list.find((x) => x.loginId === sheetId);
        if (!o) return null;
        const mine = o.loginId === session.identity.loginId;
        const manageable = !mine && allowed.includes(o.role);
        const close = () => setSheetId(null);
        return (
          <div className="scrim bottom" onClick={(e) => e.target === e.currentTarget && close()}>
            <div className="sheet" role="dialog" aria-modal="true" aria-labelledby="op-act-title">
              <div className="grip" />
              <div className="row" style={{ gap: 12 }}>
                <span className="av" aria-hidden="true">
                  {o.displayName.charAt(0)}
                </span>
                <span className="col">
                  <span className="tm" id="op-act-title">
                    {o.displayName}
                    {mine && '（自分）'}
                  </span>
                  <span className="lm soft">{o.loginId}</span>
                </span>
              </div>
              {manageable && (
                <fieldset className="ropts">
                  <legend className="lm soft">ロール</legend>
                  {OPERATOR_ROLES.filter((r) => allowed.includes(r) || r === o.role).map((r) => (
                    <button
                      key={r}
                      type="button"
                      className="ropt"
                      aria-pressed={o.role === r}
                      disabled={!allowed.includes(r)}
                      onClick={() => {
                        close();
                        changeRole(o, r);
                      }}
                    >
                      <span className="tag">LV {ROLE_LEVELS[r]}</span>
                      <span className="ll">{ROLE_LABELS[r]}</span>
                    </button>
                  ))}
                </fieldset>
              )}
              <div className="sheet-acts">
                <button
                  className="btn tonal"
                  onClick={() => {
                    close();
                    setEditing(o);
                  }}
                >
                  <AIcon name="pen" />
                  ID と名前を変える
                </button>
                {manageable && (
                  <>
                    <button
                      className="btn tonal"
                      onClick={() => {
                        close();
                        action(o, 'reset');
                      }}
                    >
                      仮パスワードを再発行
                    </button>
                    <button
                      className={o.active ? 'btn2 danger' : 'btn out'}
                      onClick={() => {
                        close();
                        action(o, o.active ? 'disable' : 'enable');
                      }}
                    >
                      {o.active ? '利用を停止する' : '利用を再開する'}
                    </button>
                  </>
                )}
              </div>
            </div>
          </div>
        );
      })()}
      {phone && !adding && (
        <button className="pfab" onClick={() => setAdding(true)}>
          <AIcon name="plus" />
          アカウントを追加
        </button>
      )}
      {(!phone || adding) && <CreateForm
        sheet={phone}
        onClose={() => setAdding(false)}
        session={session}
        allowed={allowed}
        onCreate={async (loginId, displayName, role) => {
          const res = await act(() => session.api<CreateOperatorResponse>({ op: 'createOperator', loginId, displayName, role }));
          if (res) {
            setIssued({ title: 'アカウントを作成しました', loginId: res.loginId, password: res.temporaryPassword });
            setAdding(false);
          }
          return res !== null;
        }}
      />}
    </>
  );
}

/** ID と表示名の変更。自分の ID を変えると再ログインになる */
function EditSheet({ o, mine, onSave, onClose }: { o: OperatorSummary; mine: boolean; onSave: (o: OperatorSummary, newLoginId: string, displayName: string) => Promise<boolean>; onClose: () => void }) {
  const [loginId, setLoginId] = useState(o.loginId);
  const [displayName, setDisplayName] = useState(o.displayName);
  const [busy, setBusy] = useState(false);
  const normalized = normalizeLoginId(loginId);
  const name = displayName.trim();
  const changed = (normalized !== null && normalized !== o.loginId) || (name !== '' && name !== o.displayName);
  const idChanged = normalized !== null && normalized !== o.loginId;

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (!normalized || !name || !changed) return;
    setBusy(true);
    const ok = await onSave(o, normalized, name);
    setBusy(false);
    if (ok) onClose();
  }

  return (
    <div className="scrim" onClick={(e) => e.target === e.currentTarget && !busy && onClose()}>
      <form className="sheet" role="dialog" aria-modal="true" aria-labelledby="op-edit-title" onSubmit={(e) => void submit(e)}>
        <div className="grip" />
        <span className="hl" id="op-edit-title">
          {mine ? '自分の ID と名前を変える' : `${o.displayName}（${o.loginId}）の ID と名前を変える`}
        </span>
        <p className="small p">
          ID を変えると、この人のいまのログインはすぐに無効になり、新しい ID で入り直してもらいます（パスワードは変わりません）。名前だけならログインはそのままです。
          {mine && ' 自分の ID を変えると、メッセージのあとにログアウトします。'}
        </p>
        <div className="field">
          <label className="label" htmlFor="op-edit-id">
            運営ID（半角英数字・-・_ の3〜40文字）
          </label>
          <input id="op-edit-id" className="in" autoComplete="off" value={loginId} onChange={(e) => setLoginId(e.target.value)} aria-invalid={normalized === null} />
        </div>
        <div className="field">
          <label className="label" htmlFor="op-edit-name">
            表示名（40文字まで）
          </label>
          <input id="op-edit-name" className="in" autoComplete="off" maxLength={40} value={displayName} onChange={(e) => setDisplayName(e.target.value)} />
        </div>
        {idChanged && mine && (
          <Notice kind="warn" icon="alert">
            自分の ID を変えると再ログインが必要です。新しい ID を控えてから変更してください。
          </Notice>
        )}
        <div className="adm-dlg-ops">
          <button type="button" className="btn2" disabled={busy} onClick={onClose}>
            やめる
          </button>
          <button className="btn" type="submit" disabled={busy || !normalized || !name || !changed}>
            変更する
          </button>
        </div>
      </form>
    </div>
  );
}

function CreateForm({
  allowed,
  onCreate,
  sheet = false,
  onClose,
}: {
  session: AdminSession;
  allowed: OperatorRole[];
  onCreate: (loginId: string, displayName: string, role: OperatorRole) => Promise<boolean>;
  /** スマホでは下から出るシートにする */
  sheet?: boolean;
  onClose?: () => void;
}) {
  const [loginId, setLoginId] = useState('');
  const [displayName, setDisplayName] = useState('');
  const [role, setRole] = useState<OperatorRole>(allowed.includes('member') ? 'member' : (allowed[0] ?? 'member'));
  const [busy, setBusy] = useState(false);
  const normalized = normalizeLoginId(loginId);

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (!normalized) return;
    setBusy(true);
    const ok = await onCreate(normalized, displayName.trim(), role);
    setBusy(false);
    if (ok) {
      setLoginId('');
      setDisplayName('');
    }
  }

  const fields = (
    <>
      <div className="field">
        <label className="label" htmlFor="op-id">
          運営ID（半角英数字・-・_ の3〜40文字）
        </label>
        <input id="op-id" className="in" autoComplete="off" value={loginId} onChange={(e) => setLoginId(e.target.value)} />
      </div>
      <div className="field">
        <label className="label" htmlFor="op-name">
          表示名
        </label>
        <input id="op-name" className="in" autoComplete="off" maxLength={40} value={displayName} onChange={(e) => setDisplayName(e.target.value)} />
      </div>
      <div className="field">
        <label className="label" htmlFor="op-role">
          ロール
        </label>
        <select id="op-role" className="sel" value={role} onChange={(e) => setRole(e.target.value as OperatorRole)}>
          {allowed.map((r) => (
            <option key={r} value={r}>
              {ROLE_LABELS[r]}
            </option>
          ))}
        </select>
      </div>
      <button className="btn" type="submit" disabled={busy || !normalized || !displayName.trim()}>
        追加して仮パスワードを表示
      </button>
    </>
  );
  if (sheet) {
    return (
      <div className="scrim bottom" onClick={(e) => e.target === e.currentTarget && !busy && onClose?.()}>
        <form className="sheet" role="dialog" aria-modal="true" aria-labelledby="op-add-title" onSubmit={(e) => void submit(e)}>
          <div className="grip" />
          <span className="hl" id="op-add-title">
            アカウントを追加
          </span>
          <p className="small p">追加すると仮パスワードを一度だけ表示します。</p>
          {fields}
        </form>
      </div>
    );
  }
  return (
    <Card as="form" title="アカウントを追加" aside="追加すると仮パスワードを一度だけ表示します" onSubmit={(e) => void submit(e)}>
      {fields}
    </Card>
  );
}
