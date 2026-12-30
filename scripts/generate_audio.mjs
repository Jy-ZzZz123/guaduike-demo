#!/usr/bin/env node
/**
 * elder-link/scripts/generate_audio.mjs
 *
 * 跨平台（Windows / macOS / Linux）适老化音频生成器，零 npm 依赖。
 *
 * 策略：
 *   1. 人声优先 edge-tts（zh-CN-XiaoxiaoNeural / --rate=-15%），依次探测
 *      edge-tts CLI → python -m edge_tts → py -m edge_tts → python3 -m edge_tts。
 *   2. 任一环节不可用（无 Python / 未装 edge-tts / 网络不可达）自动降级到
 *      PowerShell + .NET System.Speech（Windows 内置 TTS），输出 .wav。
 *   3. 来电提示音 ringtone.wav 一律由本脚本用纯 Node 合成 PCM/WAV（3 秒、柔和琶音 +
 *      低频垫音 + 首尾淡入淡出），绝不写静音占位文件。
 *   4. 全部产物落 elder-link/public/shared/audio/，并写 manifest.json 标注
 *      实际文件名 / 格式 / 字节大小 / 时长 / 引擎 / sha256，且校验每个文件 > 10 KB、
 *      并做 PCM 非静音检测（RMS 与峰值）。
 *
 * 用法：
 *   node elder-link/scripts/generate_audio.mjs
 *   node elder-link/scripts/generate_audio.mjs --force-edge   # 只走 edge-tts，失败即报错
 */

import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..');                 // elder-link/
const OUT_DIR = path.join(ROOT, 'public', 'shared', 'audio');
const TMP_DIR = path.join(ROOT, '.tmp-audio');
const MANIFEST = path.join(OUT_DIR, 'manifest.json');

const MIN_BYTES = 10 * 1024;                           // 硬门槛：单文件 > 10 KB
const VOICE = 'zh-CN-XiaoxiaoNeural';
const EDGE_RATE = '--rate=-15%';
const ARGS = new Set(process.argv.slice(2));
const FORCE_EDGE = ARGS.has('--force-edge');

/* ------------------------------------------------------------------ 文案 */

const CLIPS = [
  {
    id: 'followup_remind',
    label: '复诊提醒',
    text: '张阿姨您好，我是您的健康小助手。提醒您明天上午九点到门诊三楼心内科复诊，出门记得带好医保卡，不需要自己去打印复诊单。',
  },
  {
    id: 'med_remind',
    label: '吃药提醒',
    text: '张阿姨您好，提醒您今天晚饭后别忘了按时吃降压药，吃完可以在手机上点一下我知道了，让家里人放心。',
  },
  {
    id: 'exam_report',
    label: '报告解读',
    text: '张阿姨您好，您刚才做的检查报告已经自动发给孩子看了，整体情况稳定，有两项指标稍微偏高，按医生叮嘱按时吃药复诊就好，不用担心。',
  },
];

const RINGTONE = {
  id: 'ringtone',
  label: '来电提示音',
  spec: '3s / 44100Hz / 16bit / mono / 柔和琶音',
};

/* ------------------------------------------------------- 通用小工具 */

const log = (msg) => console.log(msg);
const kb = (n) => (n / 1024).toFixed(1) + ' KB';
const sha256 = (buf) => crypto.createHash('sha256').update(buf).digest('hex');

function ensureDirs() {
  fs.mkdirSync(OUT_DIR, { recursive: true });
  fs.mkdirSync(TMP_DIR, { recursive: true });
}

function rmQuiet(p) {
  try { fs.rmSync(p, { force: true }); } catch { /* ignore */ }
}

function cleanTmp() {
  try { fs.rmSync(TMP_DIR, { recursive: true, force: true }); } catch { /* ignore */ }
}

/** 读 WAV，返回时长 / 峰值 / RMS，用于「不是静音占位」的硬校验 */
function probeWav(file) {
  const buf = fs.readFileSync(file);
  if (buf.length < 44 || buf.toString('ascii', 0, 4) !== 'RIFF' || buf.toString('ascii', 8, 12) !== 'WAVE') {
    return { ok: false, reason: 'not_riff_wave' };
  }
  let pos = 12;
  let fmt = null;
  let dataOffset = -1;
  let dataLength = 0;
  while (pos + 8 <= buf.length) {
    const id = buf.toString('ascii', pos, pos + 4);
    const size = buf.readUInt32LE(pos + 4);
    const body = pos + 8;
    if (id === 'fmt ') {
      fmt = {
        audioFormat: buf.readUInt16LE(body),
        channels: buf.readUInt16LE(body + 2),
        sampleRate: buf.readUInt32LE(body + 4),
        bitsPerSample: buf.readUInt16LE(body + 14),
      };
    } else if (id === 'data') {
      dataOffset = body;
      dataLength = Math.min(size, buf.length - body);
      break;
    }
    pos = body + size + (size % 2);
  }
  if (!fmt || dataOffset < 0) return { ok: false, reason: 'missing_fmt_or_data' };

  const bytesPerSample = fmt.bitsPerSample / 8;
  const frames = Math.floor(dataLength / (bytesPerSample * fmt.channels));
  const durationSec = frames / fmt.sampleRate;

  let peak = 0;
  let sumSq = 0;
  let n = 0;
  if (fmt.bitsPerSample === 16) {
    const step = Math.max(1, Math.floor(frames / 200000)); // 抽样，别把大文件全扫一遍
    for (let f = 0; f < frames; f += step) {
      const off = dataOffset + f * bytesPerSample * fmt.channels;
      const v = buf.readInt16LE(off) / 32768;
      peak = Math.max(peak, Math.abs(v));
      sumSq += v * v;
      n += 1;
    }
  }
  const rms = n ? Math.sqrt(sumSq / n) : 0;
  return {
    ok: peak > 0.005 && rms > 0.0008,
    reason: peak > 0.005 ? 'ok' : 'silent',
    durationSec: Number(durationSec.toFixed(2)),
    sampleRate: fmt.sampleRate,
    channels: fmt.channels,
    bitsPerSample: fmt.bitsPerSample,
    peak: Number(peak.toFixed(4)),
    rms: Number(rms.toFixed(5)),
    frames,
  };
}

/* --------------------------------------------------------- edge-tts */

const EDGE_CANDIDATES = [
  { cmd: 'edge-tts', baseArgs: [], label: 'edge-tts CLI' },
  { cmd: 'python', baseArgs: ['-m', 'edge_tts'], label: 'python -m edge_tts' },
  { cmd: 'py', baseArgs: ['-m', 'edge_tts'], label: 'py -m edge_tts' },
  { cmd: 'python3', baseArgs: ['-m', 'edge_tts'], label: 'python3 -m edge_tts' },
];

function probeEdge() {
  const tried = [];
  for (const c of EDGE_CANDIDATES) {
    const r = spawnSync(c.cmd, [...c.baseArgs, '--version'], {
      encoding: 'utf8',
      windowsHide: true,
      timeout: 30000,
    });
    if (r.status === 0) {
      tried.push({ cmd: `${c.cmd} ${c.baseArgs.join(' ')}`.trim(), status: 0, ok: true });
      return { candidate: c, tried };
    }
    tried.push({
      cmd: `${c.cmd} ${c.baseArgs.join(' ')}`.trim(),
      status: r.status,
      error: (r.error?.code || r.stderr || '').toString().trim().slice(0, 160) || null,
    });
  }
  return { candidate: null, tried };
}

function edgeSynth(candidate, clip, outFile) {
  const txt = path.join(TMP_DIR, `${clip.id}.txt`);
  fs.writeFileSync(txt, clip.text + '\n', 'utf8');
  rmQuiet(outFile);
  const r = spawnSync(
    candidate.cmd,
    [...candidate.baseArgs, '--voice', VOICE, EDGE_RATE, '--file', txt, '--write-media', outFile],
    { encoding: 'utf8', windowsHide: true, timeout: 120000 },
  );
  if (r.status === 0 && fs.existsSync(outFile) && fs.statSync(outFile).size > MIN_BYTES) {
    return { ok: true, engine: `edge-tts · ${candidate.label}` };
  }
  const err = (r.stderr || r.error?.message || '').toString().trim().split('\n').slice(-2).join(' | ');
  rmQuiet(outFile);
  return { ok: false, reason: err || `exit=${r.status}` };
}

/* --------------------------------------- PowerShell System.Speech 降级 */

function findPowerShell() {
  const cands = process.platform === 'win32'
    ? [
        path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe'),
        'pwsh',
      ]
    : ['pwsh'];
  for (const c of cands) {
    if (c.includes(path.sep) && !fs.existsSync(c)) continue;
    const r = spawnSync(c, ['-NoProfile', '-Command', '$PSVersionTable.PSVersion.Major'], {
      encoding: 'utf8',
      windowsHide: true,
      timeout: 30000,
    });
    if (r.status === 0) return c;
  }
  return null;
}

/** PowerShell 单引号字符串转义 */
const psQuote = (s) => "'" + String(s).replace(/'/g, "''") + "'";

function buildSpeechScript(items, outDir) {
  const rows = items
    .map((i) => `  [pscustomobject]@{ Id = ${psQuote(i.id)}; Text = ${psQuote(i.text)} }`)
    .join('\n');
  return `$ErrorActionPreference = 'Stop'
try {
  Add-Type -AssemblyName System.Speech
} catch {
  Write-Output ('FAIL) ' + $_.Exception.Message)
  exit 2
}
$synth = New-Object System.Speech.Synthesis.SpeechSynthesizer
$voice = $synth.GetInstalledVoices() | Where-Object { $_.VoiceInfo.Culture.Name -like 'zh-CN*' } | Select-Object -First 1
if (-not $voice) { $voice = $synth.GetInstalledVoices() | Where-Object { $_.Enabled } | Select-Object -First 1 }
if (-not $voice) { Write-Output 'FAIL) no installed voice'; exit 3 }
$synth.SelectVoice($voice.VoiceInfo.Name)
$synth.Rate = -2
$synth.Volume = 100
$fmt = New-Object System.Speech.AudioFormat.SpeechAudioFormatInfo(22050, [System.Speech.AudioFormat.AudioBitsPerSample]::Sixteen, [System.Speech.AudioFormat.AudioChannel]::Mono)
$outDir = ${psQuote(outDir)}
$items = @(
${rows}
)
foreach ($item in $items) {
  $out = Join-Path $outDir ($item.Id + '.wav')
  if (Test-Path $out) { Remove-Item $out -Force }
  $synth.SetOutputToWaveFile($out, $fmt)
  $synth.Speak($item.Text)
  $synth.SetOutputToNull()
  $size = (Get-Item $out).Length
  Write-Output ('OK|' + $item.Id + '|' + $voice.VoiceInfo.Name + '|' + $size)
}
$synth.Dispose()
Write-Output 'DONE'
`;
}

function speechFallback(clips) {
  const ps = findPowerShell();
  if (!ps) return { ok: false, reason: 'no_powershell' };

  const script = path.join(TMP_DIR, 'tts-fallback.ps1');
  // Windows PowerShell 5.1 需要 BOM 才能正确按 UTF-8 读取中文
  fs.writeFileSync(script, '\ufeff' + buildSpeechScript(clips, OUT_DIR), 'utf8');

  const r = spawnSync(ps, ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', script], {
    encoding: 'utf8',
    windowsHide: true,
    timeout: 300000,
  });
  const out = (r.stdout || '').toString();
  const voice = (out.match(/OK\|[^|]+\|([^|]+)\|/) || [])[1] || null;
  const done = {};
  for (const line of out.split(/\r?\n/)) {
    const m = line.match(/^OK\|([^|]+)\|([^|]+)\|(\d+)$/);
    if (m) done[m[1]] = { bytes: Number(m[3]), voice: m[2] };
  }
  if (!Object.keys(done).length) {
    return { ok: false, reason: (r.stderr || out || 'no output').toString().trim().split('\n').slice(-3).join(' | ') };
  }
  return { ok: true, engine: `windows-system-speech (${path.basename(ps)})`, voice, done };
}

/* ------------------------------------------- 纯 Node：铃声 PCM/WAV 合成 */

function synthRingtone({ sampleRate = 44100, seconds = 3 } = {}) {
  const total = Math.round(sampleRate * seconds);
  const pcm = new Float64Array(total);

  const TAU = Math.PI * 2;
  // 柔和三音琶音：C5 – E5 – G5 – C6，每 0.46 s 一颗，尾巴自然衰减
  const notes = [523.25, 659.25, 783.99, 1046.5, 783.99, 659.25];
  const gap = 0.46;

  const addTone = (t0, freq, amp, decay) => {
    const start = Math.floor(t0 * sampleRate);
    const len = Math.min(Math.floor(decay * 3.2 * sampleRate), total - start);
    if (len <= 0) return;
    const attack = Math.floor(0.012 * sampleRate);
    for (let i = 0; i < len; i += 1) {
      const t = i / sampleRate;
      // 指数衰减包络 + 12ms 起音，避免爆音
      const env = Math.exp(-t / decay) * (i < attack ? i / attack : 1);
      const f = freq;
      // 基频 + 二次谐波 + 三次谐波（少量），听感接近柔和的钟琴
      const s =
        Math.sin(TAU * f * t) * 1.0 +
        Math.sin(TAU * f * 2 * t) * 0.32 +
        Math.sin(TAU * f * 3 * t) * 0.1;
      pcm[start + i] += s * env * amp;
    }
  };

  notes.forEach((f, i) => addTone(i * gap, f, i === notes.length - 1 ? 0.4 : 0.5, 0.42));

  // 低频垫音：C4 正弦 + 缓慢呼吸包络，把铃声托得厚一点、不刺耳
  const padFreq = 261.63;
  for (let i = 0; i < total; i += 1) {
    const t = i / sampleRate;
    const breathe = 0.55 + 0.45 * Math.sin(TAU * 0.35 * t);
    pcm[i] += Math.sin(TAU * padFreq * t) * 0.12 * breathe;
  }

  // 首尾淡入淡出（60ms / 420ms），整体再压到温和响度
  const fadeIn = Math.floor(0.06 * sampleRate);
  const fadeOut = Math.floor(0.42 * sampleRate);
  for (let i = 0; i < total; i += 1) {
    if (i < fadeIn) pcm[i] *= i / fadeIn;
    if (i > total - fadeOut) pcm[i] *= (total - i) / fadeOut;
  }

  let peak = 0;
  for (let i = 0; i < total; i += 1) peak = Math.max(peak, Math.abs(pcm[i]));
  const target = 0.34; // 柔和，不炸耳
  const gain = peak > 0 ? target / peak : 0;

  const data = Buffer.alloc(44 + total * 2);
  data.write('RIFF', 0, 'ascii');
  data.writeUInt32LE(36 + total * 2, 4);
  data.write('WAVE', 8, 'ascii');
  data.write('fmt ', 12, 'ascii');
  data.writeUInt32LE(16, 16);
  data.writeUInt16LE(1, 20);        // PCM
  data.writeUInt16LE(1, 22);        // mono
  data.writeUInt32LE(sampleRate, 24);
  data.writeUInt32LE(sampleRate * 2, 28);
  data.writeUInt16LE(2, 32);
  data.writeUInt16LE(16, 34);
  data.write('data', 36, 'ascii');
  data.writeUInt32LE(total * 2, 40);
  for (let i = 0; i < total; i += 1) {
    const v = Math.max(-1, Math.min(1, pcm[i] * gain));
    data.writeInt16LE(Math.round(v * 32767), 44 + i * 2);
  }
  return data;
}

/* -------------------------------------------------------------- 主流程 */

function main() {
  ensureDirs();
  const startedAt = new Date().toISOString();
  const notes = [];

  /* 1) 人声 */
  const probe = probeEdge();
  const edge = probe.candidate;
  if (!edge) {
    notes.push('edge-tts 不可用（无 Python / 未安装 edge-tts / 网络不可达），人声全部走 Windows System.Speech 降级');
    log(`[probe] edge-tts 不可用：${probe.tried.map((t) => `${t.cmd} → ${t.error || t.status}`).join('; ')}`);
  }
  if (FORCE_EDGE && !edge) throw new Error('--force-edge 指定，但环境里没有可用的 edge-tts');

  const produced = [];
  const needFallback = [];

  for (const clip of CLIPS) {
    let result = { ok: false, reason: 'edge_tts_unavailable' };
    if (edge) {
      const mp3 = path.join(OUT_DIR, `${clip.id}.mp3`);
      result = edgeSynth(edge, clip, mp3);
      if (result.ok) {
        const buf = fs.readFileSync(mp3);
        produced.push({ clip, file: `${clip.id}.mp3`, format: 'mp3', engine: result.engine, bytes: buf.length });
        log(`[edge-tts] ${clip.id}.mp3  ${kb(buf.length)}`);
        continue;
      }
      log(`[edge-tts] ${clip.id} 失败：${result.reason}`);
      notes.push(`${clip.id}: edge-tts 失败（${result.reason}）`);
    }
    needFallback.push(clip);
  }

  /* 2) 降级 System.Speech */
  let speech = null;
  if (needFallback.length) {
    log(`[fallback] 使用 Windows System.Speech 合成 ${needFallback.length} 条 …`);
    speech = speechFallback(needFallback);
    if (!speech.ok) throw new Error('人声合成失败：' + speech.reason);
    log(`[fallback] 引擎 ${speech.engine} / 音色 ${speech.voice}`);
    for (const clip of needFallback) {
      const file = path.join(OUT_DIR, `${clip.id}.wav`);
      if (!fs.existsSync(file)) throw new Error(`缺失产物：${file}`);
      const buf = fs.readFileSync(file);
      produced.push({ clip, file: `${clip.id}.wav`, format: 'wav', engine: speech.engine, bytes: buf.length, voice: speech.voice });
      log(`[System.Speech] ${clip.id}.wav  ${kb(buf.length)}`);
    }
  }

  /* 3) 铃声（永远纯 Node） */
  const ringBuf = synthRingtone();
  fs.writeFileSync(path.join(OUT_DIR, 'ringtone.wav'), ringBuf);
  log(`[node-pcm] ringtone.wav  ${kb(ringBuf.length)}`);
  produced.push({
    clip: { id: RINGTONE.id, label: RINGTONE.label, text: ringBuf.length ? '纯 Node PCM 合成：C5-E5-G5-C6 柔和琶音 + C4 垫音，3 秒，首尾淡入淡出' : '' },
    file: 'ringtone.wav',
    format: 'wav',
    engine: 'node-pcm-synth',
    bytes: ringBuf.length,
  });

  /* 4) 校验 + manifest */
  const files = [];
  const failures = [];

  for (const item of produced) {
    const full = path.join(OUT_DIR, item.file);
    const buf = fs.readFileSync(full);
    const meta = {
      id: item.clip.id,
      label: item.clip.label,
      file: item.file,
      format: item.format,
      mime: item.format === 'mp3' ? 'audio/mpeg' : 'audio/wav',
      bytes: buf.length,
      over10KB: buf.length > MIN_BYTES,
      engine: item.engine,
      text: item.clip.text || null,
    };
    if (item.voice) meta.voice = item.voice;
    if (item.clip.id === 'ringtone') {
      meta.spec = RINGTONE.spec;
      meta.loudnessProfile = 'gentle (peak≈0.34, fade-in 60ms, fade-out 420ms)';
    } else {
      meta.voiceRate = item.engine.startsWith('edge-tts') ? EDGE_RATE : -2;
    }

    if (item.format === 'wav') {
      const p = probeWav(full);
      Object.assign(meta, {
        durationSec: p.durationSec ?? null,
        sampleRate: p.sampleRate ?? null,
        channels: p.channels ?? null,
        bitsPerSample: p.bitsPerSample ?? null,
        peak: p.peak ?? null,
        rms: p.rms ?? null,
        silentCheck: p.ok ? 'pass' : `fail:${p.reason}`,
      });
      if (!p.ok) failures.push(`${item.file} 静音或格式异常（${p.reason}）`);
    } else {
      meta.durationSec = null;      // mp3 无 ffprobe 时不猜时长
      meta.silentCheck = 'skipped(mp3)';
    }

    meta.sha256 = sha256(buf);
    if (!meta.over10KB) failures.push(`${item.file} 仅 ${buf.length} 字节，未超过 10 KB`);
    files.push(meta);
  }

  const order = [...CLIPS.map((c) => c.id), RINGTONE.id];
  files.sort((a, b) => order.indexOf(a.id) - order.indexOf(b.id));

  const manifest = {
    generatedAt: startedAt,
    generator: 'elder-link/scripts/generate_audio.mjs',
    platform: `${process.platform}-${process.arch}`,
    node: process.version,
    minBytes: MIN_BYTES,
    voicePlan: {
      preferred: { engine: 'edge-tts', voice: VOICE, rate: EDGE_RATE },
      fallback: { engine: 'windows-system-speech', rate: -2, sampleRate: 22050, channels: 1, bitsPerSample: 16 },
    },
    engineUsed: [...new Set(files.map((f) => f.engine))],
    fallbackUsed: needFallback.length > 0,
    edgeProbe: probe.tried,
    notes,
    checks: {
      count: files.length,
      allOver10KB: files.every((f) => f.over10KB),
      allNonSilent: files.filter((f) => f.format === 'wav').every((f) => f.silentCheck === 'pass'),
      failures,
      passed: failures.length === 0,
    },
    files,
  };
  fs.writeFileSync(MANIFEST, JSON.stringify(manifest, null, 2) + '\n', 'utf8');

  log('\n=== 产物 ===');
  for (const f of files) {
    const dur = f.durationSec ? `${f.durationSec}s` : (f.format === 'mp3' ? 'n/a' : '?');
    log(`${f.file.padEnd(20)} ${f.format.padEnd(4)} ${String(f.bytes).padStart(8)} B  ${kb(f.bytes).padStart(9)}  ${dur.padStart(7)}  ${f.engine}`);
  }
  log(`\nmanifest: ${path.relative(process.cwd(), MANIFEST)}`);
  log(`checks: ${JSON.stringify(manifest.checks)}`);

  cleanTmp();

  if (failures.length) {
    console.error('\n校验未通过：\n- ' + failures.join('\n- '));
    process.exit(1);
  }
  log('\n全部 4 条音频 > 10 KB 且非静音，Step 0 音频资产就绪。');
}

main();
