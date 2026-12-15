'use strict'
const $ = (id) => document.getElementById(id)
const paths = {
  radio:
    'M9 8a5 5 0 0 0 0 8m6-8a5 5 0 0 1 0 8M6 4a10 10 0 0 0 0 16M18 4a10 10 0 0 1 0 16M12 11v2',
  clock: 'M3 12a9 9 0 1 0 9-9 9 9 0 0 0-9 9M12 7v5l3 2',
  layers: 'M2 8l10-5 10 5-10 5zM2 12l10 5 10-5M2 16l10 5 10-5',
  pulse: 'M2 12h5l3-9 4 18 3-9h5',
  chart: 'M3 3v17h18M6 15l5-6 4 3 6-8',
  file: 'M3 19V5h7l2 3h9v11zM3 19l3-8h15',
  focus:
    'M3 9V3h6M15 3h6v6M3 15v6h6M21 15v6h-6M10 12a2 2 0 1 0 4 0 2 2 0 1 0-4 0',
  play: 'M7 4l12 8-12 8Z',
  pause: 'M8 5v14M16 5v14',
  alert: 'M12 3L2 21h20zM12 9v5m0 3v.1',
  battery: 'M2 6h17v12H2zM22 10v4M5 9v6m4-6v6',
  bolt: 'M14 2L4 14h7l-1 8 10-13h-7z',
  motor: 'M3 16a10 10 0 1 1 18 0M12 14l5-6M10 15a2 2 0 1 0 4 0 2 2 0 1 0-4 0',
  duty: 'M3 17h4V6h9v11h5',
}
function icon(k, n = 17) {
  return (
    '<svg width="' +
    n +
    '" height="' +
    n +
    '" viewBox="0 0 24 24" fill="' +
    (k === 'play' ? 'currentColor' : 'none') +
    '" stroke="currentColor" stroke-width="1.9" stroke-linejoin="round" stroke-linecap="round"><path d="' +
    paths[k] +
    '"/></svg>'
  )
}
document
  .querySelectorAll('i[data-i]')
  .forEach((i) => (i.innerHTML = icon(i.dataset.i)))
const finite = Number.isFinite,
  fmt = (x, n = 0) =>
    finite(x)
      ? x.toLocaleString('en-US', {
          minimumFractionDigits: n,
          maximumFractionDigits: n,
        })
      : '—'
const blue = '#295cf5',
  amber = '#ee872f',
  mint = '#55e5d1'
const sw = (name, color) =>
  '<span><b class="sw" style="background:' + color + '"></b>' + name + '</span>'
let mode = 'live',
  frames = [],
  at = 0,
  playing = false,
  live = [],
  connected = false,
  session = '',
  maps = [],
  mapName = '',
  grid = null,
  zoom = 1,
  dx = 0,
  dy = 0,
  manual = false,
  loadID = 0
let token,
  vehicle,
  armed = false,
  attempt = 0,
  autoReplay = false
const localFiles = new Map()
const browserID = crypto.randomUUID()
document.addEventListener('pointerdown', () => {
  autoReplay = false
  manual = true
})
const scanKey = '/scan',
  preview = '/boongboong_auto/ftg_preview'
function normalize(d, t, hz, link) {
  const c = d['/sensors/core'] || {},
    joy = d['/joy'],
    a = d['/ackermann_cmd']
  const speed = a?.speed,
    rpm = c.erpm
  return {
    t,
    rpm,
    target: d['/commands/motor/speed']?.target_erpm,
    amps: c.current_motor,
    input: c.current_input,
    duty: finite(c.duty_cycle) ? c.duty_cycle * 100 : null,
    voltage: c.voltage_input,
    fault: c.fault_code,
    scan: d[scanKey],
    hz,
    link,
    joy: joy?.buttons?.[1],
    estop: !!d['/estop'],
    speed,
    ftg: d['/ftg/drive']?.speed,
    drive: (d['/drive'] || d[preview])?.speed,
    steer: finite(a?.steering_angle)
      ? (a.steering_angle * 180) / Math.PI
      : null,
  }
}
function parseLog(raw) {
  let msgs = [],
    sessionInfo = ''
  for (const line of raw.split('\n')) {
    if (!line.trim()) continue
    let v
    try {
      v = JSON.parse(line)
    } catch {
      continue
    }
    if (!v || !finite(v.time_ns) || typeof v.topic !== 'string') continue
    if (v.topic === 'session') {
      sessionInfo = v.mode === 'ftg-preview' ? '미리보기' : 'FTG'
      continue
    }
    if (
      v.topic === scanKey &&
      (!Array.isArray(v.ranges) ||
        !finite(v.angle_increment) ||
        !finite(v.angle_min))
    )
      continue
    msgs.push(v)
  }
  if (
    !msgs.some((m) =>
      [scanKey, '/sensors/core', '/ftg/drive'].includes(m.topic),
    )
  )
    throw Error('FTG 자동 기록 형식의 JSONL 파일을 선택해 주세요.')
  msgs.sort((a, b) => a.time_ns - b.time_ns)
  const start = msgs[0].time_ns,
    end = (msgs.at(-1).time_ns - start) / 1e9,
    step = Math.max(0.05, end / 18000)
  if (end > 86400) throw Error('하루 이내의 주행 기록을 선택해 주세요.')
  const data = Object.create(null),
    a = [],
    scans = []
  for (let t = 0, j = 0; t < end + step; t += step) {
    while (j < msgs.length && (msgs[j].time_ns - start) / 1e9 <= t) {
      const m = msgs[j++]
      data[m.topic] = m
      if (m.topic === scanKey) scans.push((m.time_ns - start) / 1e9)
    }
    for (const k of Object.keys(data))
      if (t - (data[k].time_ns - start) / 1e9 > (k === '/joy' ? 0.5 : 0.25))
        delete data[k]
    while (scans.length && scans[0] < t - 1) scans.shift()
    a.push(normalize(data, t, t >= 1 ? scans.length : null, null))
  }
  return [a, sessionInfo]
}
const samples = () => (mode === 'live' ? live : frames)
function current() {
  const a = samples()
  if (mode === 'live') return a.at(-1) || {}
  if (!a.length) return {}
  return (
    a[Math.min(a.length - 1, Math.floor((at + 1e-8) / (a[1]?.t || 1)))] || {}
  )
}
function stop() {
  playing = false
  $('play').innerHTML = icon('play')
}
function showHistory() {
  if (frames.length) change('log')
  else if ($('runs').value) $('runs').onchange()
  else error('저장된 주행 기록이 없습니다.')
}
function change(to) {
  stop()
  mode = to
  $('live').classList.toggle('active', to === 'live')
  $('history').classList.toggle('active', to !== 'live')
  $('runs').hidden = to === 'live'
  $('playback').hidden = to === 'live'
  $('maps').value = 'scan'
  resetMap()
  $('events').hidden = to === 'live'
  $('cursor').max = frames.at(-1)?.t || 1
  $('error').hidden = true
  render()
}
$('live').onclick = () => {
  manual = true
  loadID++
  change('live')
}
$('history').onclick = () => {
  manual = true
  showHistory()
}
function error(msg) {
  $('error').hidden = false
  $('error').textContent = msg
}
async function openLog(name, read) {
  manual = true
  stop()
  let id = ++loadID
  try {
    error('기록을 불러오는 중…')
    const raw = await read()
    if (id !== loadID) return
    const result = parseLog(raw)
    $('events').replaceChildren()
    const rows = result[0]
    const lost = rows.find(
      (x, i) =>
        i >= 5 &&
        x.target > 0 &&
        x.duty === 0 &&
        Math.abs(x.rpm) < 50 &&
        rows.slice(i - 5, i).every((y) => y.target > 0 && Math.abs(y.rpm) < 50),
    )
    const eStop = rows.find((x) => x.estop || x.joy === 1)
    const noScan = rows.find((x, i) => i > 0 && !x.scan && rows[i - 1].scan)
    for (const [label, v] of [
      ['모터 출력 중단', lost],
      ['비상정지 신호', eStop],
      ['스캔 끊김', noScan],
    ]) {
      if (!v) continue
      const button = document.createElement('button')
      button.textContent = v.t.toFixed(2) + '초 · ' + label + ' ↗'
      button.onclick = () => seek(v.t)
      $('events').append(button)
    }
    frames = result[0]
    session = result[1]
    at = frames.find((x) => x.scan || finite(x.rpm))?.t || 0
    if (![...$('runs').options].some((x) => x.value === name))
      $('runs').add(new Option(name, name))
    $('runs').value = name
    change('log')
  } catch (e) {
    error(e.message)
  }
}
$('import').onclick = () => $('upload').click()
$('upload').onchange = (e) => {
  const file = e.target.files[0]
  e.target.value = ''
  if (!file) return
  if (file.size > 67108864)
    return error('64 MB 이하의 로그 파일을 선택해 주세요.')
  localFiles.set('로컬 · ' + file.name, file)
  openLog('로컬 · ' + file.name, () => file.text())
}
$('runs').onchange = () => {
  const name = $('runs').value
  if (localFiles.has(name))
    return openLog(name, () => localFiles.get(name).text())
  openLog(name, async () => {
    const r = await fetch('/log/' + encodeURIComponent(name))
    if (!r.ok)
      throw Error(
        r.status === 413
          ? '64 MB를 초과한 기록입니다.'
          : 'Jetson에서 로그를 가져오지 못했습니다.',
      )
    return r.text()
  })
}
function setMaps(names) {
  if (maps.join() === names.join() && $('maps').options.length) return
  maps = names
  $('maps').replaceChildren(new Option('차량 중심 스캔', 'scan'))
  for (const n of names)
    $('maps').add(
      new Option(
        '저장 지도 · ' +
          n.slice(8, 10) +
          '.' +
          n.slice(10, 12) +
          ' ' +
          n.slice(13, 15) +
          ':' +
          n.slice(15, 17) +
          ':' +
          n.slice(17, 19),
        n,
      ),
    )
  resetMap()
}
function resetMap() {
  zoom = 1
  dx = dy = 0
  mapName = $('maps').value
  grid = null
  if (mapName && mapName !== 'scan') {
    const name = mapName
    fetch('/map/' + name)
      .then((r) => r.json())
      .then((g) => {
        if (mapName === name) {
          grid = g
          drawMap()
        }
      })
      .catch(() => error('저장 지도 로드 실패'))
  }
  drawMap()
}
$('maps').onchange = resetMap
$('plus').onclick = () => {
  zoom = Math.min(8, zoom * 1.3)
  drawMap()
}
$('minus').onclick = () => {
  zoom = Math.max(0.4, zoom / 1.3)
  drawMap()
}
$('center').onclick = () => {
  zoom = 1
  dx = dy = 0
  drawMap()
}
let drag = null
$('map').onpointerdown = (e) => {
  drag = [e.clientX - dx, e.clientY - dy]
  e.target.setPointerCapture(e.pointerId)
}
$('map').onpointermove = (e) => {
  if (drag) {
    dx = e.clientX - drag[0]
    dy = e.clientY - drag[1]
    drawMap()
  }
}
$('map').onpointerup = $('map').onpointercancel = () => (drag = null)
function context(id) {
  const c = $(id),
    w = c.clientWidth,
    h = c.clientHeight,
    r = Math.min(2, devicePixelRatio)
  if (c.width !== Math.round(w * r) || c.height !== Math.round(h * r)) {
    c.width = w * r
    c.height = h * r
  }
  const ctx = c.getContext('2d')
  ctx.setTransform(r, 0, 0, r, 0, 0)
  ctx.clearRect(0, 0, w, h)
  return [ctx, w, h]
}
function line(c, x, y, X, Y, color, width = 1) {
  c.strokeStyle = color
  c.lineWidth = width
  c.beginPath()
  c.moveTo(x, y)
  c.lineTo(X, Y)
  c.stroke()
}
function drawMap() {
  const [c, w, h] = context('map'),
    f = current(),
    saved = mapName && mapName !== 'scan',
    s = f.scan
  if (!w || !h) return
  let x = w / 2 + dx,
    y = h / 2 + dy,
    ppm =
      zoom *
      (saved && grid
        ? Math.min(w / (grid.h * grid.res), h / (grid.w * grid.res)) * 0.95
        : Math.min(w, h) / 8)
  const step = ppm * (ppm < 27 ? 2 : 1)
  for (let i = x % step; i < w; i += step) line(c, i, 0, i, h, '#20314a')
  for (let i = y % step; i < h; i += step) line(c, 0, i, w, i, '#20314a')
  $('empty').textContent = ''
  $('pos').textContent = ''
  $('scale').style.width = (ppm >= 130 ? ppm / 2 : step) + 'px'
  $('scale').textContent = (ppm >= 130 ? '0.5' : ppm < 27 ? '2' : '1') + ' m'
  if (saved) {
    $('tag').textContent =
      '저장 지도  /  ' +
      mapName.slice(4, 8) +
      '.' +
      mapName.slice(8, 10) +
      '.' +
      mapName.slice(10, 12)
    $('legend').innerHTML =
      sw('장애물', mint) +
      sw('빈 공간', '#325373') +
      sw('미측정', '#111d31') +
      '<em>차량 위치 미표시</em>'
    if (!grid) return
    const { w: W, h: H, res, pixels } = grid,
      k = res * ppm
    c.save()
    c.translate(x, y)
    c.rotate(-Math.PI / 2)
    for (let j = 0; j < pixels.length; j++) {
      const v = pixels[j]
      if (v === 128) continue
      c.fillStyle = v <= 89 ? '#55e5d1' : v >= 205 ? '#294661' : '#41748b'
      c.fillRect(
        ((j % W) - W / 2) * k,
        (Math.floor(j / W) - H / 2) * k,
        k + 0.4,
        k + 0.4,
      )
    }
    c.restore()
    for (let i = x % step; i < w; i += step) line(c, i, 0, i, h, '#93bfff12')
    for (let i = y % step; i < h; i += step) line(c, 0, i, w, i, '#93bfff12')
    $('pos').textContent = '5 cm / px'
  } else {
    $('tag').textContent = mode === 'live' ? '실시간 스캔' : '기록 스캔'
    let nearest = Infinity,
      count = 0
    if (s) {
      for (let j = 0; j < s.ranges.length; j++) {
        let r = s.ranges[j]
        if (!finite(r) || r <= 0 || r < s.range_min || r > s.range_max) continue
        let a = s.angle_min + j * s.angle_increment,
          X = x - r * Math.sin(a) * ppm,
          Y = y - r * Math.cos(a) * ppm
        if (j % 4 === 0) line(c, x, y, X, Y, '#3a9ed022')
        c.fillStyle = r < 0.42 ? '#ff9d67' : mint
        c.fillRect(X - 1.4, Y - 1.4, 2.8, 2.8)
        nearest = Math.min(nearest, r)
        count++
      }
    }
    if (!count)
      $('empty').textContent =
        mode === 'live' && !connected
          ? 'Jetson 연결 대기 중'
          : mode === 'live' && f.link === 0
            ? 'LiDAR 유선 링크 끊김 · 복구 후 자동 표시'
            : '유효한 LiDAR 스캔 없음'
    else {
      line(c, x, y, x, y - ppm, '#78aaff', 2)
      c.fillStyle = '#3a74ff'
      c.strokeStyle = 'white'
      c.lineWidth = 2
      c.beginPath()
      c.moveTo(x, y - 14)
      c.lineTo(x + 9, y + 10)
      c.lineTo(x, y + 6)
      c.lineTo(x - 9, y + 10)
      c.closePath()
      c.fill()
      c.stroke()
      $('pos').textContent = count + ' / ' + s.ranges.length + ' pts'
    }
    $('legend').innerHTML =
      sw('LiDAR', mint) +
      sw('0.42 m 이내', '#ff9d67') +
      sw('차량', blue) +
      '<em>최단 거리 ' +
      fmt(nearest, 2) +
      ' m</em>'
  }
}
const series = {
  rpm: [
    ['target', '목표 ERPM', amber],
    ['rpm', '실측 ERPM', blue],
  ],
  amps: [
    ['amps', '모터 A', blue],
    ['input', '입력 A', amber],
  ],
  duty: [['duty', '듀티비 %', blue]],
  voltage: [['voltage', '입력 V', blue]],
  speed: [
    ['ftg', 'FTG m/s', amber],
    ['speed', '최종 m/s', blue],
  ],
}
function drawChart() {
  const a = samples(),
    kind = $('series').value,
    fields = series[kind]
  $('chartKey').innerHTML = fields
    .map(([key, name, color]) => sw(name, color))
    .join('')
  const [c, w, h] = context('plot'),
    left = 49,
    right = w - 17,
    top = 12,
    base = h - 28
  const start = mode === 'live' ? (a.at(-1)?.t || 0) - 30 : 0
  const span = mode === 'live' ? 30 : Number($('cursor').max)
  const X = (t) => left + ((t - start) / span) * (right - left)
  let hi = -Infinity,
    lo = Infinity
  for (const v of a)
    for (const [k] of fields)
      if (finite(v[k])) {
        hi = Math.max(hi, v[k])
        lo = Math.min(lo, v[k])
      }
  const empty = !finite(hi)
  if (empty) {
    hi = 1
    lo = 0
  }
  if (kind !== 'voltage') lo = Math.min(0, lo)
  const tick =
    kind === 'rpm'
      ? 500
      : kind === 'voltage'
        ? 0.5
        : kind === 'speed'
          ? 0.1
          : hi > 10
            ? 5
            : 1
  hi = Math.max(tick, Math.ceil(hi / tick) * tick)
  lo = Math.floor(lo / tick) * tick
  if (lo === hi) {
    lo -= tick
    hi += tick
  }
  const Y = (v) => base - ((v - lo) / (hi - lo)) * (base - top)
  c.font = '11px Menlo, monospace'
  c.fillStyle = '#738199'
  c.textAlign = 'right'
  for (let i = 0; i <= 4; i++) {
    let v = lo + ((hi - lo) * i) / 4,
      y = Y(v)
    line(c, left, y, right, y, '#e8edf4')
    if (!empty) c.fillText(String(+v.toFixed(2)), left - 8, y + 4)
  }
  c.textAlign = 'center'
  for (let i = 0; i <= 5; i++) {
    const s = start + (span * i) / 5
    c.fillText(
      (mode === 'live' ? Math.round((i - 5) * 6) : +s.toFixed(1)) + 's',
      X(s),
      h - 7,
    )
  }
  c.save()
  c.beginPath()
  c.rect(left - 1, 0, right - left + 2, base + 2)
  c.clip()
  for (const [k, name, color] of fields) {
    let prev = null
    c.strokeStyle = color
    c.lineWidth = 2
    c.beginPath()
    for (const v of a) {
      if (!finite(v[k])) {
        prev = null
        continue
      }
      if (!prev || v.t - prev.t > 0.6) c.moveTo(X(v.t), Y(v[k]))
      else c.lineTo(X(v.t), Y(v[k]))
      prev = v
    }
    c.stroke()
  }
  c.restore()
  if (mode !== 'live') {
    line(c, X(at), top, X(at), base, '#7585a5')
    for (const [k, , color] of fields)
      if (finite(current()[k])) {
        c.fillStyle = color
        c.beginPath()
        c.arc(X(at), Y(current()[k]), 4.5, 0, Math.PI * 2)
        c.fill()
        c.strokeStyle = '#fff'
        c.stroke()
      }
  }
  if (empty) {
    c.fillStyle = '#66758c'
    c.fillText('수신 데이터 없음', w / 2, base / 2)
  }
}
function render() {
  controls()
  const v = current(),
    rt = mode === 'live',
    a = samples(),
    b = a.indexOf(v)
  const metrics = [
    ['battery', '배터리 전압', v.voltage, 1, 'V'],
    ['motor', '모터 회전수', v.rpm, 0, 'ERPM'],
    ['bolt', '모터 전류', v.amps, 2, 'A'],
    ['duty', '듀티비', v.duty, 1, '%'],
    ['pulse', '목표 속도', v.speed, 3, 'm/s'],
    ['focus', '조향 명령', v.steer, 1, '°'],
  ]
  $('metrics').innerHTML = metrics
    .map(
      ([k, title, x, n, u]) =>
        '<div class="metric"><div class="label">' +
        icon(k, 16) +
        title +
        '</div><div class="number ' +
        (k === 'battery' && x != null && x < 11.1
          ? 'warn'
          : k === 'motor'
            ? 'blue'
            : '') +
        '">' +
        fmt(x, n) +
        '<small>' +
        u +
        '</small></div></div>',
    )
    .join('')
  $('stamp').textContent = rt
    ? '실시간 · 읽기 전용'
    : session + ' · ' + at.toFixed(2) + '초'
  let title = '신호 수신 중',
    msg = '표시값은 ROS 수신 시점 기준입니다.',
    ok = false
  const stalled =
    b > 0 &&
    v.target > 0 &&
    Math.abs(v.rpm) < 50 &&
    v.duty === 0 &&
    a
      .slice(Math.max(0, b - 5), b)
      .every((x) => x.target > 0 && Math.abs(x.rpm) < 50)
  if (rt && !connected) {
    title = 'Jetson 데이터 없음'
    msg = 'SSH 연결과 ROS 환경을 확인하세요. 자동으로 재연결합니다.'
  } else if (v.estop || v.joy === 1) {
    title = '비상정지 신호 감지'
    msg = 'B 버튼 또는 /estop 정지 명령이 감지됐습니다.'
  } else if (v.fault) {
    title = 'VESC 오류 코드 ' + fmt(v.fault)
    msg = '모터 컨트롤러 진단이 필요합니다.'
  } else if (v.link === 0) {
    title = 'LiDAR 유선 링크 끊김'
    msg =
      'Jetson 이더넷 포트에서 신호가 감지되지 않습니다. LiDAR 전원과 케이블을 확인하세요.'
  } else if (stalled) {
    title = '속도 명령 중 모터 출력 중단'
    msg =
      '목표 ' +
      fmt(v.target) +
      ' ERPM · 실측 ' +
      fmt(v.rpm) +
      ' ERPM · 듀티비 0%. VESC 최소 속도 설정과 구동 상태를 확인하세요.'
  } else if (!v.scan) {
    title = 'LiDAR 스캔 미수신'
    msg = '이 구간에 유효한 /scan 메시지가 없습니다.'
  } else if (!finite(v.rpm)) {
    title = 'VESC 데이터 미수신'
    msg = '모터 회전수와 전류를 확인할 수 없습니다.'
  } else if (v.voltage < 11.1) {
    title = '배터리 전압 확인'
    msg = '3S 공칭 전압 11.1V 미만입니다. 셀별 전압은 별도 확인이 필요합니다.'
  } else if (v.joy == null) {
    title = '조이스틱 신호 미수신'
    msg = 'B 버튼 상태를 확인할 수 없습니다.'
  } else ok = true
  $('diagnosis').classList.toggle('good', ok)
  $('diagnosis').innerHTML =
    '<strong>' + icon(ok ? 'pulse' : 'alert') + title + '</strong>' + msg
  $('mode').textContent = rt ? '현재 상태' : '기록 시점 기준'
  const sig = [
    [
      'LiDAR',
      v.scan ? fmt(v.hz) + ' Hz' : v.link === 0 ? '링크 끊김' : '미수신',
    ],
    ['VESC', v.fault == null ? '미수신' : '오류 코드 ' + fmt(v.fault)],
    ['조이스틱', v.joy == null ? '미수신' : v.joy ? 'B 눌림' : 'B 해제'],
    ['비상정지 명령', v.estop ? '수신' : '미수신'],
    ['입력 전류', fmt(v.input, 2) + ' A'],
    ['FTG 속도', fmt(v.ftg, 3) + ' m/s'],
    ['제동 노드 출력', fmt(v.drive, 3) + ' m/s'],
    ['목표 회전수', fmt(v.target) + ' ERPM'],
    ['실측 회전수', fmt(v.rpm) + ' ERPM'],
    [
      'LiDAR 유효점',
      v.scan
        ? v.scan.ranges.filter(
            (x) => finite(x) && x >= v.scan.range_min && x <= v.scan.range_max,
          ).length +
          ' / ' +
          v.scan.ranges.length
        : '—',
    ],
  ]
  if (rt && vehicle)
    sig.push(
      [
        '유선 포트',
        vehicle.link === 1
          ? '연결'
          : vehicle.link === 0
            ? '신호 없음'
            : '미확인',
      ],
      ['LiDAR 발행자', vehicle.lidar_driver ? '있음' : '없음'],
      ['VESC 장치', vehicle.vesc ? '감지' : '미감지'],
      ['조이스틱 장치', vehicle.pad ? '감지' : '미감지'],
      ['차량 스택', vehicle.stack ? '연결' : '확인 필요'],
    )
  $('signals').innerHTML = sig
    .map(
      ([k, val]) =>
        '<div><span class="label">' +
        k +
        '</span><strong>' +
        val +
        '</strong></div>',
    )
    .join('')
  $('counter').textContent =
    at.toFixed(2) + ' / ' + Number($('cursor').max).toFixed(2) + ' s'
  $('cursor').value = at
  $('note').textContent = rt
    ? '최근 30초 · 누락된 신호는 빈 구간으로 표시됩니다.'
    : '기록 재생 · 수신 시각 기준 50 ms 간격으로 표시합니다. 저장 지도와 스캔의 좌표는 일치하지 않을 수 있습니다.'
  drawMap()
  drawChart()
}
$('series').onchange = drawChart
function seek(t) {
  stop()
  at = Math.max(0, Math.min(t, Number($('cursor').max)))
  render()
}
$('cursor').oninput = (e) => seek(+e.target.value)
$('plot').onclick = (e) => {
  if (mode !== 'live')
    seek(
      ((e.offsetX - 49) / ($('plot').clientWidth - 66)) *
        Number($('cursor').max),
    )
}
$('play').onclick = () => {
  if (playing) return stop()
  if (at >= Number($('cursor').max)) at = 0
  playing = true
  $('play').innerHTML = icon('pause')
  let last = performance.now()
  function tick(now) {
    if (!playing) return
    if (now - last >= 45) {
      at += ((now - last) / 1000) * parseFloat($('rate').value)
      last = now
      if (at >= Number($('cursor').max)) {
        at = Number($('cursor').max)
        stop()
      }
      render()
    }
    if (playing) requestAnimationFrame(tick)
  }
  requestAnimationFrame(tick)
}
const began = performance.now()
let initial = true
async function poll() {
  let state
  try {
    state = await (
      await fetch('/state', { signal: AbortSignal.timeout(1800) })
    ).json()
  } catch {
    state = { status: 'server', frame: null }
  }
  document.querySelector('.ip').textContent = state.target || 'Jetson'
  token = state.token
  vehicle = state.frame
  connected = !!vehicle
  controls()
  $('connection').textContent =
    {
      online: 'Jetson 연결됨',
      connecting: 'SSH 연결 중',
      offline: 'SSH 연결 끊김',
      ros_error: 'ROS 연결 오류',
      stale: '수신 지연',
      server: '서버 연결 끊김',
    }[state.status] || '확인 중'
  $('connection').classList.toggle('ok', connected)
  if (state.maps) setMaps(state.maps)
  if (state.logs)
    for (const name of state.logs) {
      if (![...$('runs').options].some((o) => o.value === name)) {
        const n = name.split('-')[1]
        $('runs').add(
          new Option(
            name.slice(4, 6) +
              '월 ' +
              name.slice(6, 8) +
              '일 ' +
              n.slice(0, 2) +
              ':' +
              n.slice(2, 4) +
              ':' +
              n.slice(4, 6) +
              (name.includes('preview') ? ' · 미리보기' : ' · FTG 주행'),
            name,
          ),
        )
      }
    }
  const t = (performance.now() - began) / 1000,
    f = state.frame
  live.push(normalize(f?.data || {}, t, f?.hz, f?.link))
  while (live[0]?.t < t - 30) live.shift()
  if (initial && state.logs?.length) {
    initial = false
    const pick = state.logs.find((x) => !x.includes('preview'))
    if (!manual && pick && !f?.data?.['/scan'] && !f?.data?.['/sensors/core']) {
      await openLog(pick, async () => {
        const r = await fetch('/log/' + pick)
        if (!r.ok) throw Error('기록을 불러오지 못했습니다.')
        return r.text()
      })
      if (frames.length) {
        autoReplay = true
        seek(
          frames.find((x) => x.target > 0 && x.rpm > 500 && x.duty > 0)?.t || 0,
        )
      }
    }
  }
  if (autoReplay && f?.data?.['/scan']) {
    autoReplay = false
    change('live')
  }
  if (mode === 'live') render()
}
async function loop() {
  try {
    await poll()
  } finally {
    setTimeout(loop, 200)
  }
}
window.addEventListener('resize', () => {
  drawMap()
  drawChart()
})
function controls() {
  const v = vehicle,
    lock = !!v?.stopped,
    active = !!v?.active
  $('start').disabled =
    mode !== 'live' ||
    !v?.ready ||
    v.issues.length > 0 ||
    lock ||
    active ||
    armed
  $('reset').hidden = !lock
  $('reset').disabled = !v?.ready || mode !== 'live'
  $('start').hidden = lock
  $('driveStatus').textContent = !v
    ? '차량 연결 대기'
    : lock
      ? '비상정지 명령 유지 중'
      : active
        ? 'FTG 실행 중'
        : armed
          ? '시작 확인 중'
          : v.issues.length
            ? '주행 대기'
            : '주행 준비 완료'
  $('reason').textContent = !v
    ? '연결이 끊기면 현장에서 B 버튼으로 정지하세요.'
    : lock
      ? (v.message || '대시보드 정지') + ' · 실시간 탭에서 해제'
      : active
        ? '최대 0.35 m/s · 자동 제동 켜짐'
        : v.issues.length
          ? '확인 필요　' +
            v.issues
              .filter(
                (k) =>
                  v.issues.length < 3 ||
                  !['스캔', '차량 정지 및 입력 중립'].includes(k),
              )
              .join(' · ')
          : mode === 'live'
            ? 'FTG · 최대 0.35 m/s · 자동 제동 켜짐'
            : '실시간 탭에서 주행을 시작하세요.'
  $('history').disabled = $('import').disabled = active || armed
  if ($('confirm').open && $('start').disabled) $('confirm').close()
}
async function send(action) {
  const res = await fetch('/command', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'X-Boong-Token': token || '',
    },
    body: JSON.stringify({ action, id: browserID, nonce: vehicle?.nonce }),
    keepalive: action === 'stop',
    signal: AbortSignal.timeout(1100),
  })
  if (!res.ok)
    throw Error(
      '명령 전달 실패 · 현장에서 조이스틱 B를 누르고 연결을 확인하세요.',
    )
}
function emergency() {
  armed = false
  attempt++
  $('confirm').close()
  error('정지 명령 전송 중 · 정지 여부를 차량에서 확인하세요.')
  send('stop')
    .then(() => {
      error('정지 요청 전송됨 · 실제 정지를 확인하고 필요하면 B를 누르세요.')
    })
    .catch((e) => error(e.message))
}
$('stop').onclick = emergency
$('start').onclick = () => $('confirm').showModal()
$('cancel').onclick = () => $('confirm').close()
$('go').onclick = async () => {
  $('confirm').close()
  if ($('start').disabled || document.hidden) return
  armed = true
  const id = ++attempt
  controls()
  $('error').hidden = true
  try {
    await send('start')
  } catch (e) {
    emergency()
    return
  }
  setTimeout(() => {
    if (attempt === id && armed && !vehicle?.active) emergency()
  }, 1600)
}
$('reset').onclick = async () => {
  if (!confirm('대시보드 정지를 해제할까요? 자동으로 출발하지 않습니다.'))
    return
  try {
    await send('reset')
    $('error').hidden = true
  } catch (e) {
    error(e.message)
  }
}
setInterval(() => {
  if (!armed) return
  if (vehicle?.stopped) {
    armed = false
    return
  }
  if (!connected || document.hidden || mode !== 'live') {
    emergency()
    return
  }
  send('beat').catch(() => {
    if (armed) emergency()
  })
}, 200)
window.addEventListener(
  'keydown',
  (e) => {
    if (e.code === 'Space') {
      e.preventDefault()
      if (!e.repeat) emergency()
    }
  },
  true,
)
document.addEventListener('visibilitychange', () => {
  if (document.hidden && armed) emergency()
})
window.addEventListener('pagehide', () => {
  if (armed) emergency()
})
change('live')
loop()
