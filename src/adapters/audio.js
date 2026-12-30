'use strict';

const fs = require('fs');
const path = require('path');

const FILES = Object.freeze({
  followup: 'followup_remind.wav',
  med: 'med_remind.wav',
  exam_ready: 'exam_report.wav',
  exam: 'exam_report.wav',
  ringtone: 'ringtone.wav',
});

// root is the project root, not an arbitrary file path supplied by an API request.
function createAudioCatalog({ root = path.resolve(__dirname, '..', '..') } = {}) {
  const directory = path.join(root, 'public', 'shared', 'audio');
  const entries = new Map();
  let manifest;
  try {
    manifest = JSON.parse(fs.readFileSync(path.join(directory, 'manifest.json'), 'utf8'));
  } catch (_) {
    // Missing/unusable recordings must not prevent dynamic, safe speech text.
    return { get: () => null };
  }

  for (const entry of (manifest && Array.isArray(manifest.files) ? manifest.files : [])) {
    const file = entry && entry.file;
    if (typeof file !== 'string' || !Object.values(FILES).includes(file) ||
        path.posix.basename(file) !== file || path.win32.basename(file) !== file || path.extname(file) !== '.wav') continue;
    let fd;
    try {
      const filename = path.join(directory, file);
      // A basename symlink must not redirect the catalog outside its asset directory.
      if (!fs.lstatSync(filename).isFile()) continue;
      fd = fs.openSync(filename, 'r');
      const header = Buffer.alloc(12);
      if (fs.readSync(fd, header, 0, 12, 0) !== 12 ||
          header.toString('latin1', 0, 4) !== 'RIFF' || header.toString('latin1', 8, 12) !== 'WAVE') continue;
      entries.set(file, Object.freeze({
        audioFile: file,
        audioUrl: `/public/shared/audio/${file}`,
        // Transcript of a demo recording, NOT verified personalized medical information.
        audioText: typeof entry.text === 'string' ? entry.text : '',
        preRecorded: true,
        playbackPolicy: 'dynamic_text_preferred',
        demoOnly: true,
      }));
    } catch (_) {
      // Fail closed for absent, unreadable or invalid assets; callers retain dynamic scripts.
    } finally {
      if (fd !== undefined) fs.closeSync(fd);
    }
  }

  function get(templateId) {
    if (!Object.prototype.hasOwnProperty.call(FILES, templateId)) return null;
    const entry = entries.get(FILES[templateId]);
    return entry ? { ...entry } : null;
  }

  return { get };
}

module.exports = { createAudioCatalog };
