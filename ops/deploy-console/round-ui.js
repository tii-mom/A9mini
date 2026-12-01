const el = (id) => document.getElementById(id);
const names = {
  'open-round': '开启新一轮',
  'cancel-empty': '空轮秒撤',
  'emergency-abort': '锁仓期紧急无损中止',
  'top-up-pool': '国库/运营分批注资',
  'propose-role': '提出角色轮换',
  'accept-role': '新角色确认接任',
  'execute-role': '执行角色轮换',
  'cancel-role': '取消角色轮换',
  'retry-user-payout': '重试滞留用户出账',
  'settle-round': '单笔结算',
};
const units = (n, d) => {
  const s = BigInt(n)
    .toString()
    .padStart(d + 1, '0');
  return s.slice(0, -d) + '.' + s.slice(-d);
};
const usd = (n) => '$' + units(n, 8);
const a9 = (n) => {
  const [whole, fraction] = units(n, 9).split('.');
  const decimals = fraction.replace(/0+$/, '');
  return BigInt(whole).toLocaleString('en-US') + (decimals ? '.' + decimals : '') + ' A9';
};
const remaining = (n) => {
  const t = Math.max(0, n - Math.floor(Date.now() / 1000));
  return Math.floor(t / 3600) + '时 ' + Math.floor((t % 3600) / 60) + '分 ' + (t % 60) + '秒';
};
function rows(id, entries) {
  el(id).replaceChildren(
    ...entries.flatMap(([k, v]) => {
      const dt = document.createElement('dt'),
        dd = document.createElement('dd');
      dt.textContent = k;
      dd.textContent = v;
      return [dt, dd];
    }),
  );
}
async function api(path, options) {
  const r = await fetch('/api/ops/' + path, options);
  const j = await r.json();
  if (!r.ok || !j.ok) throw new Error(j.error || '请求失败');
  return j.data;
}
export function setupRoundPanel(wallet, canon) {
  let checkedCandles = null,
    state = null,
    result = null,
    input = null,
    revision = 0,
    epoch = 0,
    busy = false,
    archives = [],
    defaults = {};
  const profile = () => el('profile').value,
    controller = () => el('controller').value.trim(),
    action = () => el('action').value;
  const value = (id) => el(id)?.value.trim() || '';
  const note = (text) => {
    el('sign-note').textContent = text;
  };
  function discard() {
    checkedCandles = null;
    revision++;
    result = null;
    input = null;
    el('proposal').hidden = true;
    note('');
  }
  function reset() {
    epoch++;
    state = null;
    archives = [];
    discard();
    rows('round-state', []);
    fields();
  }
  for (const [k, label] of Object.entries(names)) el('action').add(new Option(label, k));
  function draw() {
    if (!state) return;
    const s = state,
      pending = s.pendingRoleUpdate;
    rows('round-state', [
      ['轮号 / 状态', s.currentRoundId + ' / ' + s.status],
      ['未划拨奖池', a9(s.poolRemainingRaw)],
      ['历史滚存', a9(s.carryRaw)],
      ['下轮预算估算', a9(s.nextRewardBudget.totalRaw)],
      ['剩余团队池', a9(s.teamPoolRemainingRaw)],
      ['基准价 TWAP', s.twap === '0' ? '未记录' : usd(s.twap)],
      ['目标价', s.target === '0' ? '未设置' : usd(s.target)],
      ['总锁仓', a9(s.totalStakeRaw)],
      [
        '锁仓截止',
        s.stakeCloseAt
          ? new Date(s.stakeCloseAt * 1000).toLocaleString() + ' · ' + remaining(s.stakeCloseAt)
          : '尚未开轮',
      ],
      [
        '待轮换角色',
        pending ? [pending.keeper, pending.roundOpener, pending.teamWallet, pending.newOpenerAccepted ? '已确认接任' : '待新opener确认'].join(' / ') : '无提案',
      ],
      ...(pending
        ? [
            [
              '执行时间',
              new Date(pending.executeAfter * 1000).toLocaleString() +
                ' · ' +
                remaining(pending.executeAfter),
            ],
          ]
        : []),
    ]);
  }
  async function refresh() {
    const id = ++epoch;
    discard();
    state = null;
    rows('round-state', []);
    validate();
    el('read-note').textContent = '正在读取 TonCenter…';
    try {
      const q = '?profile=' + encodeURIComponent(profile());
      const [s, files] = await Promise.all([
        api('status' + q + '&controller=' + encodeURIComponent(controller())),
        api('archives' + q),
      ]);
      if (epoch !== id) return;
      state = s;
      archives = files;
      fields();
      draw();
      el('read-note').textContent = '链上读取时间 ' + new Date().toLocaleTimeString();
    } catch (e) {
      if (epoch === id) el('read-note').textContent = e.message;
    }
  }
  el('profile').onchange = () => {
    reset();
    el('controller').value = defaults[profile()] || '';
    el('network-badge').textContent = profile().toUpperCase();
    el('network-badge').className =
      'chip ' + (profile() === 'mainnet' ? 'red' : profile() === 'testnet-fast' ? 'gold' : 'green');
    el('ops-view').classList.toggle('mainnet', profile() === 'mainnet');
    el('read-note').textContent = '请输入此网络的 v17.3 主控地址';
    if (controller()) refresh();
  };
  let timer;
  el('controller').oninput = () => {
    reset();
    clearTimeout(timer);
    el('read-note').textContent = '等待有效地址';
    if (controller().length >= 48) timer = setTimeout(refresh, 400);
  };
  el('read-state').onclick = refresh;
  function field(id, title, kind = 'text') {
    const label = document.createElement('label'),
      i = document.createElement('input');
    label.textContent = title;
    i.type = kind;
    i.id = id;
    if (kind === 'file') i.accept = '.json,application/json';
    i.autocomplete = 'off';
    label.append(i);
    el('op-fields').append(label);
    return i;
  }
  function shortcuts(values, cb) {
    const box = document.createElement('div');
    box.className = 'shortcuts';
    for (const label of values) {
      const b = document.createElement('button');
      b.className = 'btn btn-sec';
      b.textContent = label;
      b.onclick = () => {
        try {
          cb(label);
          discard();
          validate();
        } catch (e) {
          note(e.message);
        }
      };
      box.append(b);
    }
    el('op-fields').append(box);
  }
  function baseRaw() {
    const v = value('base');
    if (!v && state?.currentRoundId === 0) return BigInt(state.p0);
    return decimal(v);
  }
  function decimal(v) {
    if (!/^\d{1,38}(\.\d{1,8})?$/.test(v)) throw new Error('请输入有效美元价格（最多 8 位小数）');
    const [a, b = ''] = v.split('.');
    return BigInt(a + b.padEnd(8, '0'));
  }
  function fields() {
    el('op-fields').replaceChildren();
    switch (action()) {
      case 'open-round':
        field('nextRound', '新轮号').value = state ? state.currentRoundId + 1 : '';
        field('base', '基准价（USD）').placeholder =
          state?.currentRoundId === 0 ? '首轮留空使用 ' + usd(state.p0) : '0.00116';
        field('target', '目标价（USD）');
        shortcuts(['1.3×', '1.5×', '1.8×', '2.0×'], (v) => {
          el('target').value = units((baseRaw() * BigInt(v.replace(/[.×]/g, ''))) / 10n, 8);
        });
        field('market', '市场参考价（USD，可选）');
        field('override', '已知悉偏差并强制覆盖', 'checkbox');
        break;
      case 'top-up-pool':
        field('reward', '奖池 A9');
        field('team', '团队池 A9');
        field('funder', '注资发起地址（treasury 或 roundOpener）').value = state?.treasury || state?.roundOpener || '';
        break;
      case 'retry-user-payout':
        field('payoutId', '待恢复出账编号（payoutId）');
        break;
      case 'propose-role':
        field('keeper', '新 keeper');
        field('opener', '新 roundOpener');
        field('teamWallet', '新 teamWallet');
        break;
      case 'settle-round': {
        const label = document.createElement('label'),
          select = document.createElement('select');
        select.id = 'archive';
        label.textContent = '已归档 K 线';
        select.add(new Option('使用上传文件', ''));
        for (const f of archives) select.add(new Option(f, f));
        label.append(select);
        el('op-fields').append(label);
        field('file', '上传 K 线 JSON（主网需含已核验行情证据）', 'file');
        const button = document.createElement('button');
        button.className = 'btn btn-sec';
        button.textContent = '核对 12 根 K 线';
        button.onclick = async () => {
          const id = revision;
          try {
            const data = await api('check-settlement', {
              method: 'POST',
              headers: { 'content-type': 'application/json' },
              body: JSON.stringify(await form()),
            });
            if (id === revision) {
              checkedCandles = data;
              validate();
            }
          } catch (e) {
            if (id === revision) note(e.message);
          }
        };
        el('op-fields').append(button);
        break;
      }
    }
    validate();
  }
  function problem() {
    if (!state) return '请先读取链上状态';
    const a = action(),
      active = state.status === 'ACTIVE',
      pending = state.pendingRoleUpdate;
    if (a === 'open-round') {
      if (
        active ||
        state.endAt ||
        +value('nextRound') !== state.currentRoundId + 1 ||
        state.nextRewardBudget.totalRaw === '0'
      )
        return '轮号、奖池或前轮状态不满足开轮条件';
      const b = baseRaw(),
        t = decimal(value('target'));
      if (!b || t < (b * 13n) / 10n || t > b * 2n) return '目标价须在基准价的 1.30× 至 2.00× 范围内';
      if (value('market')) {
        const m = decimal(value('market'));
        if (!m) return '参考价须大于零';
        if ((b > m ? b - m : m - b) * 100n > m * 5n && !el('override').checked)
          return '偏差超过 ±5%，请核对价格';
      }
    }
    if (a === 'cancel-empty' && (!active || state.totalStakeRaw !== '0'))
      return '只可撤销锁仓额为零的活跃轮次';
    if (a === 'emergency-abort' && (!active || (state.stakeCloseAt && Date.now() / 1000 >= state.stakeCloseAt)))
      return '仅 24H 锁仓期内可紧急中止，进入冲价观察期后不可撤销';
    if (a === 'accept-role' && (!pending || pending.newOpenerAccepted))
      return '当前无待确认的新角色提案';
    if (a === 'execute-role' && (!pending || !pending.newOpenerAccepted || active || Date.now() / 1000 < pending.executeAfter))
      return '须先由新 roundOpener 确认接任、等待时间锁到期且当前没有活跃轮次';
    if (a === 'retry-user-payout' && !/^[1-9]\d{0,9}$/.test(value('payoutId')))
      return '请输入有效的正整数 payoutId';
    if (a === 'cancel-role' && !pending) return '没有待取消提案';
    if (a === 'propose-role' && pending) return '已有待执行提案';
    if (a === 'top-up-pool' && state.endAt) return '协议已结束';
    if (
      a === 'settle-round' &&
      (!active || Date.now() / 1000 < state.stakeCloseAt + (profile() === 'testnet-fast' ? 60 : 43200))
    )
      return '须等待活跃轮次观察窗结束';
    if (a === 'settle-round' && !checkedCandles) return '请先核对 12 根 K 线';
    return '';
  }
  function validate() {
    let msg;
    try {
      msg = problem();
    } catch (e) {
      msg = e.message;
    }
    el('op-note').textContent =
      msg ||
      (checkedCandles ? checkedCandles.qualified + '/12 · ' + checkedCandles.hash : '') ||
      (action() === 'emergency-abort' ? '100% 无损退本金，基础奖池原路退回、历史滚存保留，零销毁。' : '');
    el('build').disabled = busy || !!msg;
  }
  el('action').onchange = () => {
    discard();
    fields();
  };
  el('op-fields').oninput = () => {
    discard();
    validate();
  };
  async function form() {
    const f = {
      profile: profile(),
      controller: controller(),
      action: action(),
      roundId: state.currentRoundId,
    };
    for (const id of [
      'nextRound',
      'base',
      'target',
      'market',
      'reward',
      'team',
      'funder',
      'payoutId',
      'keeper',
      'opener',
      'teamWallet',
      'archive',
    ])
      if (el(id)) f[id] = value(id);
    if (el('override')) f.override = el('override').checked;
    if (action() === 'settle-round' && !f.archive) {
      const file = el('file').files[0];
      if (!file || file.size > 4 * 1024 * 1024) throw new Error('请选择 4 MiB 以内的行情文件');
      f.evidence = JSON.parse(await file.text());
    }
    return f;
  }
  const build = (f) =>
    api('build-proposal', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(f),
    });
  const warning = () =>
    profile().toUpperCase() +
    ' · ' +
    names[action()] +
    '\n' +
    controller() +
    '\n' +
    (action() === 'emergency-abort' ? '100% 无损退本金、奖池原路还账、零销毁。' : '');
  el('build').onclick = async () => {
    if (!confirm('确认生成此网络的未签名消息？\n' + warning())) return;
    const candles = checkedCandles;
    discard();
    checkedCandles = candles;
    const id = revision;
    busy = true;
    validate();
    note('正在核验链上状态并生成 BoC…');
    try {
      const f = await form(),
        r = await build(f);
      if (revision !== id) return;
      if (candles && JSON.stringify(candles) !== JSON.stringify(r.candlePreview))
        throw new Error('行情已变化，请重新核对');
      result = r;
      input = { ...f, queryId: r.proposal.summary.queryId };
      const { message, summary } = r.proposal;
      rows('preview', [
        ['网络', f.profile.toUpperCase()],
        ['操作', names[f.action]],
        ['主控', f.controller],
        ['消息目标', message.address],
        ['附带 GRAM', units(message.amount, 9)],
        ...(summary.targetPriceUsdE8 ? [['目标单价', usd(summary.targetPriceUsdE8)]] : []),
        ...(summary.targetMultiple ? [['涨幅倍数', summary.targetMultiple + '×']] : []),
        ...(summary.rewardBudget
          ? [
              ['预计基础奖励', a9(summary.rewardBudget.baseRaw)],
              ['预计动用滚存', a9(summary.rewardBudget.carryRaw)],
              ['预计单轮预算', a9(summary.rewardBudget.totalRaw)],
            ]
          : []),
        ...(f.market ? [['参考价 / 覆盖', f.market + ' USD / ' + (f.override ? '是' : '否')]] : []),
        ...(summary.rewardAddRaw
          ? [
              ['奖池', a9(summary.rewardAddRaw)],
              ['团队池', a9(summary.teamAddRaw)],
            ]
          : []),
        ...(r.pendingRoleUpdate ? Object.entries(r.pendingRoleUpdate) : []),
        ...(summary.keeper
          ? [
              ['新 keeper', summary.keeper],
              ['新 opener', summary.roundOpener],
              ['新团队钱包', summary.teamWallet],
            ]
          : []),
        ...(r.candlePreview
          ? [
              ['达标根数', r.candlePreview.qualified + '/12'],
              ['candleHash', r.candlePreview.hash],
            ]
          : []),
      ]);
      el('proposal-json').textContent = JSON.stringify(r.proposal, null, 2);
      el('proposal').hidden = false;
      note('');
    } catch (e) {
      if (id === revision) note(e.message);
    } finally {
      busy = false;
      validate();
    }
  };
  el('copy').onclick = async () => {
    try {
      await navigator.clipboard.writeText(el('proposal-json').textContent);
      note('已复制未签名 JSON');
    } catch {
      note('复制失败，请使用下载');
    }
  };
  el('download').onclick = () => {
    const url = URL.createObjectURL(
      new Blob([el('proposal-json').textContent], { type: 'application/json' }),
    );
    const a = document.createElement('a');
    a.href = url;
    a.download = profile() + '-' + action() + '.json';
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 500);
  };
  el('sign').onclick = async () => {
    const id = revision,
      f = input,
      r = result,
      ui = wallet();
    if (!r || busy) return;
    busy = true;
    validate();
    el('sign').disabled = true;
    try {
      if (!ui) throw new Error('TonConnect 未就绪');
      if (!ui.account) {
        await ui.openModal();
        note('请扫码连接后再次点击签发');
        return;
      }
      if (!confirm('确认交给手机钱包签名发送？\n' + warning())) return;
      const fresh = await build(f);
      if (id !== revision || JSON.stringify(fresh) !== JSON.stringify(r))
        throw new Error('状态或消息已变更，请重新预览');
      const network = f.profile === 'mainnet' ? '-239' : '-3',
        account = ui.account;
      if (account?.chain !== network || !fresh.signers.some((s) => canon(s) === canon(account.address)))
        throw new Error('钱包网络或签名地址与链上角色不符');
      const { address, amount, payloadBoc } = fresh.proposal.message;
      await ui.sendTransaction({
        network,
        from: account.address,
        validUntil: Math.floor(Date.now() / 1000) + 180,
        messages: [{ address, amount, payload: payloadBoc }],
      });
      discard();
      note('钱包已返回，请刷新链上状态核对结果');
    } catch (e) {
      note(e.message);
    } finally {
      busy = false;
      el('sign').disabled = false;
      validate();
    }
  };
  let polling = false;
  setInterval(async () => {
    if (polling || busy || !state || document.hidden) return;
    const id = epoch;
    polling = true;
    try {
      const next = await api(
        'status?profile=' + encodeURIComponent(profile()) + '&controller=' + encodeURIComponent(controller()),
      );
      if (id !== epoch || busy) return;
      if (JSON.stringify(state) !== JSON.stringify(next)) {
        const newRound = next.currentRoundId !== state.currentRoundId;
        discard();
        state = next;
        if (newRound && action() === 'open-round') fields();
        draw();
        validate();
      }
      el('read-note').textContent = '链上读取时间 ' + new Date().toLocaleTimeString();
    } catch (e) {
      if (id === epoch && !busy) {
        reset();
        el('read-note').textContent = e.message + '，请重新读取';
      }
    } finally {
      polling = false;
    }
  }, 30000);
  setInterval(() => {
    if (state) {
      draw();
      validate();
    }
  }, 1000);
  api('defaults')
    .then((d) => {
      defaults = d;
      if (!controller() && d[profile()]) {
        el('controller').value = d[profile()];
        refresh();
      }
    })
    .catch((e) => note(e.message));
  fields();
}
