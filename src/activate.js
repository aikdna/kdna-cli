'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { createHash, randomUUID } = require('node:crypto');
const {
  isValidPathString,
  isSameCanonicalPath,
  isPathInsideRoot,
  readBoundedFile,
  checkDirectoryChainNoSymlinks,
} = require('./authored-input.js');
const { isProtectedBytes, readUnencryptedManifestSummary } = require('./protect.js');
const { systemWarnings, affectedByChange } = require('./lint-core.js');
const { diffViews } = require('./diff.js');

const ACTIVATE_ASSET_LIMIT = 25 * 1024 * 1024;

function sha256Prefixed(buf) {
  return 'sha256:' + createHash('sha256').update(buf).digest('hex');
}

function sanitizeFilenameSegment(raw) {
  const str = String(raw ?? '').trim();
  const stripped = str.startsWith('asset:') ? str.slice(6) : str;
  let out = '';
  let prevDash = false;
  for (let i = 0; i < stripped.length; i += 1) {
    const code = stripped.charCodeAt(i);
    const ok = (code >= 97 && code <= 122)
      || (code >= 65 && code <= 90)
      || (code >= 48 && code <= 57)
      || code === 46
      || code === 95
      || code === 45;
    if (ok) {
      out += stripped[i];
      prevDash = false;
    } else if (!prevDash && out.length > 0) {
      out += '-';
      prevDash = true;
    }
  }
  while (out.startsWith('.') || out.startsWith('-')) out = out.slice(1);
  while (out.endsWith('.') || out.endsWith('-')) out = out.slice(0, -1);
  return out.slice(0, 80) || 'asset';
}

function parseStrictSemver(verText) {
  if (typeof verText !== 'string') return null;
  const trimmed = verText.trim();
  const dashIdx = trimmed.indexOf('-');
  const corePart = dashIdx === -1 ? trimmed : trimmed.slice(0, dashIdx);
  const prePart = dashIdx === -1 ? null : trimmed.slice(dashIdx + 1);
  const nums = corePart.split('.');
  if (nums.length !== 3 || nums.some(n => !/^(0|[1-9]\d*)$/.test(n))) return null;
  const [major, minor, patch] = nums.map(Number);
  if (![major, minor, patch].every(Number.isSafeInteger)) return null;
  if (prePart !== null && prePart.length === 0) return null;
  return { major, minor, patch, pre: prePart };
}

function compareSemver(aText, bText) {
  const a = parseStrictSemver(aText);
  const b = parseStrictSemver(bText);
  if (!a || !b) return null;
  if (a.major !== b.major) return a.major > b.major ? 1 : -1;
  if (a.minor !== b.minor) return a.minor > b.minor ? 1 : -1;
  if (a.patch !== b.patch) return a.patch > b.patch ? 1 : -1;
  if (a.pre === null && b.pre === null) return 0;
  if (a.pre === null) return 1; // release > prerelease
  if (b.pre === null) return -1;
  if (a.pre === b.pre) return 0;
  return a.pre > b.pre ? 1 : -1;
}

const WIN_REPLACE_RETRY_CODES = new Set(['EEXIST', 'EPERM', 'EACCES', 'EBUSY']);
const WIN_RETRY_DELAYS_MS = [10, 25, 50];

async function writeAtomicFile(destPath, bytes, mode, assertActive = () => {}, deps = {}) {
  const fsPromises = deps.fsPromises ?? fs.promises;
  const platform = deps.platform ?? process.platform;
  const isWin32 = platform === 'win32';
  const pathImpl = isWin32 ? path.win32 : path.posix;
  const randomId = deps.randomId ?? randomUUID;
  const sleep = deps.sleep ?? (ms => new Promise(resolve => setTimeout(resolve, ms)));

  const dir = pathImpl.dirname(destPath);
  const base = pathImpl.basename(destPath);
  const tmpPath = pathImpl.join(dir, `.${base}.stage-${process.pid}-${randomId()}.tmp`);
  const stageMode = isWin32 ? (mode | 0o200) : mode;
  let fh = null;
  let renamed = false;
  try {
    assertActive();
    fh = await fsPromises.open(tmpPath, 'wx', stageMode);
    await fh.writeFile(bytes);
    await fh.sync();
    if (!isWin32) await fh.chmod(mode);
    await fh.close();
    fh = null;
    assertActive();

    if (!isWin32) {
      await fsPromises.rename(tmpPath, destPath);
      renamed = true;
      await fsPromises.chmod(destPath, mode);
    } else {
      try {
        await fsPromises.rename(tmpPath, destPath);
        renamed = true;
      } catch (err) {
        if (!err || !WIN_REPLACE_RETRY_CODES.has(err.code)) throw err;
        let destStat = null;
        let origDestMode = null;
        try {
          destStat = await fsPromises.lstat(destPath);
        } catch (statErr) {
          if (!statErr || statErr.code !== 'ENOENT') throw err;
        }
        if (destStat) {
          if (destStat.isSymbolicLink() || !destStat.isFile()) throw err;
          if (Number.isInteger(destStat.mode)) origDestMode = destStat.mode & 0o777;
          try { await fsPromises.chmod(destPath, 0o600); } catch { /* best-effort clear READONLY */ }
        }
        let lastErr = err;
        for (const delayMs of WIN_RETRY_DELAYS_MS) {
          await sleep(delayMs);
          assertActive();
          try {
            await fsPromises.rename(tmpPath, destPath);
            renamed = true;
            break;
          } catch (retryErr) {
            lastErr = retryErr;
            if (!retryErr || !WIN_REPLACE_RETRY_CODES.has(retryErr.code)) {
              if (destStat && origDestMode !== null) {
                try { await fsPromises.chmod(destPath, origDestMode); } catch { /* best-effort restore */ }
              }
              throw retryErr;
            }
          }
        }
        if (!renamed && destStat && ['EEXIST', 'EPERM', 'EACCES'].includes(lastErr?.code)) {
          const rollbackPath = pathImpl.join(dir, `.${base}.prev-${process.pid}-${randomId()}.tmp`);
          await fsPromises.rename(destPath, rollbackPath);
          try {
            await fsPromises.rename(tmpPath, destPath);
            renamed = true;
          } catch (swapErr) {
            try {
              await fsPromises.rename(rollbackPath, destPath);
              if (origDestMode !== null) {
                try { await fsPromises.chmod(destPath, origDestMode); } catch { /* best-effort restore */ }
              }
            } catch { /* best-effort rollback */ }
            throw swapErr;
          }
          try { await fsPromises.chmod(rollbackPath, 0o600); } catch { /* ignore */ }
          try { await fsPromises.unlink(rollbackPath); } catch { /* ignore */ }
        }
        if (!renamed) {
          if (destStat && origDestMode !== null) {
            try { await fsPromises.chmod(destPath, origDestMode); } catch { /* best-effort restore */ }
          }
          throw lastErr;
        }
      }
      await fsPromises.chmod(destPath, mode);
    }
  } finally {
    if (fh) {
      try { await fh.close(); } catch { /* ignore */ }
    }
    if (!renamed) {
      if (isWin32) {
        try { await fsPromises.chmod(tmpPath, 0o600); } catch { /* ignore */ }
      }
      try { await fsPromises.unlink(tmpPath); } catch { /* ignore */ }
    }
  }
}

async function activateAsset({
  incomingFile,
  targetFile,
  isRestore = false,
  expectA = undefined,
  archiveDirOption = undefined,
  allowSameVersion = false,
  hasSidedPasswords = false,
  readAssetBytes,
  admitWhole,
  viewOf,
  assertActive,
}) {
  if (!isValidPathString(targetFile) || !isValidPathString(incomingFile)) {
    return {
      status: 'rejected',
      code: 'KDNA_ASSET_INPUT_INVALID',
      reason: 'invalid_path',
      message: 'Candidate/restore path and --target path must be valid non-empty file paths.',
      action_authorized: false,
    };
  }
  const resolvedTarget = path.resolve(targetFile);
  const resolvedIncoming = path.resolve(incomingFile);
  if (resolvedTarget === resolvedIncoming || isSameCanonicalPath(resolvedTarget, resolvedIncoming)) {
    return {
      status: 'rejected',
      code: 'KDNA_ARGUMENT_CONFLICT',
      reason: 'incoming_equals_target',
      message: 'Candidate/restore path and --target path must name two distinct files.',
      action_authorized: false,
    };
  }

  const targetDir = path.dirname(resolvedTarget);
  const targetChain = await checkDirectoryChainNoSymlinks(targetDir);
  if (!targetChain.ok) {
    return {
      status: 'rejected',
      code: targetChain.reason === 'symlink_ancestor' ? 'KDNA_ACTIVATE_SYMLINK_REFUSED' : 'KDNA_SAVE_FAILED',
      reason: targetChain.reason === 'symlink_ancestor' ? 'target_parent_symlink_ancestor' : targetChain.reason,
      target: targetFile,
      message: targetChain.reason === 'symlink_ancestor'
        ? 'Parent directory chain of --target contains a symbolic link (symlinks refused).'
        : `Cannot traverse parent directory for --target: ${targetDir}`,
      action_authorized: false,
    };
  }
  let dirStat;
  try {
    dirStat = await fs.promises.lstat(targetDir);
  } catch {
    return {
      status: 'rejected',
      code: 'KDNA_SAVE_FAILED',
      reason: 'target_parent_directory_missing',
      target: targetFile,
      message: `Parent directory for --target does not exist: ${targetDir}`,
      action_authorized: false,
    };
  }
  if (!dirStat.isDirectory() || dirStat.isSymbolicLink()) {
    return {
      status: 'rejected',
      code: 'KDNA_ACTIVATE_SYMLINK_REFUSED',
      reason: 'target_parent_not_real_directory',
      target: targetFile,
      message: 'Parent directory of --target must be a real directory (symlinks refused).',
      action_authorized: false,
    };
  }

  // Acquire exclusive `<target>.lock` (wx)
  const lockPath = `${resolvedTarget}.lock`;
  let lockHandle = null;
  try {
    lockHandle = await fs.promises.open(lockPath, 'wx', 0o600);
    await lockHandle.writeFile(JSON.stringify({ pid: process.pid, target: resolvedTarget, started_at: new Date().toISOString() }) + '\n');
    await lockHandle.close();
    lockHandle = null;
  } catch (err) {
    if (lockHandle) {
      try { await lockHandle.close(); } catch { /* ignore */ }
    }
    if (err && err.code === 'EEXIST') {
      return {
        status: 'rejected',
        code: 'KDNA_ACTIVATE_LOCKED',
        lock_file: lockPath,
        message: `Another activation holds exclusive lock "${lockPath}". Wait for it to finish or remove a stale lockfile after verifying no process is active.`,
        action_authorized: false,
      };
    }
    return {
      status: 'rejected',
      code: 'KDNA_SAVE_FAILED',
      reason: 'lock_create_failed',
      lock_file: lockPath,
      action_authorized: false,
    };
  }

  try {
    // 1. Inspect existing --target if present (refusing symlinks and checking --expect-a BEFORE heavy work)
    let targetExists = false;
    let targetStat = null;
    try {
      targetStat = await fs.promises.lstat(resolvedTarget);
      targetExists = true;
    } catch (err) {
      if (!err || err.code !== 'ENOENT') {
        return {
          status: 'rejected',
          code: 'KDNA_ASSET_INPUT_INVALID',
          reason: 'target_stat_failed',
          target: targetFile,
          action_authorized: false,
        };
      }
    }

    if (targetExists) {
      if (targetStat.isSymbolicLink()) {
        return {
          status: 'rejected',
          code: 'KDNA_ACTIVATE_SYMLINK_REFUSED',
          target: targetFile,
          message: 'Refusing to activate onto a symbolic link --target; pass the real file path.',
          action_authorized: false,
        };
      }
      if (!targetStat.isFile()) {
        return {
          status: 'rejected',
          code: 'KDNA_ASSET_INPUT_INVALID',
          target: targetFile,
          reason: 'target_not_regular_file',
          message: '--target exists and is not a regular file.',
          action_authorized: false,
        };
      }
    }

    let targetBytes = null;
    let previousA = null;
    if (targetExists) {
      try {
        targetBytes = await readAssetBytes(resolvedTarget, assertActive);
      } catch {
        assertActive();
        return {
          status: 'rejected',
          code: 'KDNA_ASSET_INPUT_INVALID',
          target: targetFile,
          reason: 'unreadable_existing_target',
          action_authorized: false,
        };
      }
      previousA = sha256Prefixed(targetBytes);
    }

    if (expectA !== undefined) {
      if (!targetExists || previousA !== expectA) {
        return {
          status: 'rejected',
          code: 'KDNA_ACTIVATE_EXPECT_MISMATCH',
          expected_a: expectA,
          observed_a: previousA,
          target: targetFile,
          message: targetExists
            ? `Pre-switch --expect-a mismatch on "${targetFile}": expected ${expectA}, observed ${previousA}.`
            : `Pre-switch --expect-a "${expectA}" specified, but "${targetFile}" does not exist on disk.`,
          action_authorized: false,
        };
      }
    }

    // 2. Read & admit incoming candidate (or restore archive)
    let incomingBytes;
    try {
      incomingBytes = await readAssetBytes(resolvedIncoming, assertActive);
    } catch {
      assertActive();
      return {
        status: 'rejected',
        code: 'KDNA_ASSET_INPUT_INVALID',
        value: incomingFile,
        reason: 'unreadable_candidate_file',
        action_authorized: false,
      };
    }
    assertActive();
    const candidateA = sha256Prefixed(incomingBytes);
    const candidateSummary = readUnencryptedManifestSummary(incomingBytes);
    const candidateLocked = isProtectedBytes(incomingBytes);
    const candidateSide = hasSidedPasswords ? 'right' : 'shared';
    const candidateAdm = await admitWhole(resolvedIncoming, 'whole_asset', candidateSide);
    assertActive();
    if (candidateAdm.status !== 'accepted') {
      return {
        ...candidateAdm,
        stage: isRestore ? 'restore_candidate_admission' : 'candidate_admission',
        action_authorized: false,
      };
    }
    const candidateView = viewOf(candidateAdm);
    if (!candidateView) {
      return {
        status: 'rejected',
        code: 'READ_SNAPSHOT_UNATTESTED',
        stage: 'candidate_view',
        action_authorized: false,
      };
    }

    const candidateSysWarnings = systemWarnings(candidateView.ir);
    const candidateAssetId = candidateView.asset?.asset_id ?? candidateSummary?.asset?.asset_id ?? null;
    const candidateAssetUid = candidateSummary?.asset?.asset_uid ?? candidateView.asset?.asset_uid ?? null;
    const candidateVersion = candidateView.asset?.asset_version ?? candidateSummary?.asset?.asset_version ?? null;

    // 3. Admit existing target, check lineage & SemVer monotonicity, compute semantic diff, and archive 0o400 backup
    let previousInfo = null;
    let diffSummary = null;
    let affected = null;

    if (targetExists && targetBytes) {
      const targetSummary = readUnencryptedManifestSummary(targetBytes);
      const targetSide = hasSidedPasswords ? 'left' : 'shared';
      const targetAdm = await admitWhole(resolvedTarget, 'whole_asset', targetSide);
      assertActive();
      if (targetAdm.status !== 'accepted') {
        return {
          ...targetAdm,
          stage: 'existing_target_admission',
          action_authorized: false,
        };
      }
      const targetView = viewOf(targetAdm);
      if (!targetView) {
        return {
          status: 'rejected',
          code: 'READ_SNAPSHOT_UNATTESTED',
          stage: 'existing_target_view',
          action_authorized: false,
        };
      }

      const targetAssetId = targetView.asset?.asset_id ?? targetSummary?.asset?.asset_id ?? null;
      const targetAssetUid = targetSummary?.asset?.asset_uid ?? targetView.asset?.asset_uid ?? null;
      const targetVersion = targetView.asset?.asset_version ?? targetSummary?.asset?.asset_version ?? null;

      // Lineage guard: asset_uid match (or asset_id match if either container omits asset_uid)
      if (targetAssetUid && candidateAssetUid && targetAssetUid !== candidateAssetUid) {
        return {
          status: 'rejected',
          code: 'KDNA_ACTIVATE_LINEAGE_MISMATCH',
          target_asset_uid: targetAssetUid,
          candidate_asset_uid: candidateAssetUid,
          target_asset_id: targetAssetId,
          candidate_asset_id: candidateAssetId,
          message: `Lineage asset_uid mismatch: live target has "${targetAssetUid}", candidate has "${candidateAssetUid}".`,
          action_authorized: false,
        };
      }
      if ((!targetAssetUid || !candidateAssetUid) && targetAssetId && candidateAssetId && targetAssetId !== candidateAssetId) {
        return {
          status: 'rejected',
          code: 'KDNA_ACTIVATE_LINEAGE_MISMATCH',
          target_asset_id: targetAssetId,
          candidate_asset_id: candidateAssetId,
          message: `Lineage asset_id mismatch: live target has "${targetAssetId}", candidate has "${candidateAssetId}".`,
          action_authorized: false,
        };
      }

      // SemVer monotonicity guard (enforced on forward activate unless --allow-same-version; bypassed on --restore)
      if (!isRestore) {
        const cmp = compareSemver(candidateVersion, targetVersion);
        if (cmp !== null) {
          if (cmp < 0 || (cmp === 0 && !allowSameVersion)) {
            return {
              status: 'rejected',
              code: 'KDNA_ACTIVATE_VERSION_NOT_MONOTONIC',
              target_version: targetVersion,
              candidate_version: candidateVersion,
              message: cmp === 0
                ? `Candidate version "${candidateVersion}" equals live target version "${targetVersion}". Bump version or pass --allow-same-version.`
                : `Candidate version "${candidateVersion}" is lower than live target version "${targetVersion}". Use --restore for rollbacks.`,
              action_authorized: false,
            };
          }
        } else if (candidateVersion === targetVersion && !allowSameVersion) {
          return {
            status: 'rejected',
            code: 'KDNA_ACTIVATE_VERSION_NOT_MONOTONIC',
            target_version: targetVersion,
            candidate_version: candidateVersion,
            message: `Candidate version "${candidateVersion}" equals live target version "${targetVersion}". Bump version or pass --allow-same-version.`,
            action_authorized: false,
          };
        }
      }

      const fullDiff = diffViews(targetView, candidateView);
      diffSummary = {
        identical: Boolean(fullDiff.identical),
        manifest_changed: Array.isArray(fullDiff.manifest?.changed) ? fullDiff.manifest.changed.length : 0,
        added_judgments: Array.isArray(fullDiff.judgments?.added) ? fullDiff.judgments.added.length : 0,
        removed_judgments: Array.isArray(fullDiff.judgments?.removed) ? fullDiff.judgments.removed.length : 0,
        modified_judgments: Array.isArray(fullDiff.judgments?.changed) ? fullDiff.judgments.changed.length : 0,
        unchanged_judgments: fullDiff.judgments?.unchanged_count ?? 0,
      };
      affected = fullDiff.affected_by_change ?? affectedByChange(targetView.ir, candidateView.ir);

      // Immutable 0o400 archive backup
      const archiveDir = archiveDirOption !== undefined
        ? path.resolve(archiveDirOption)
        : path.join(targetDir, '.kdna-archive');
      const archiveChain = await checkDirectoryChainNoSymlinks(archiveDir);
      if (!archiveChain.ok) {
        return {
          status: 'rejected',
          code: archiveChain.reason === 'symlink_ancestor' ? 'KDNA_ACTIVATE_SYMLINK_REFUSED' : 'KDNA_SAVE_FAILED',
          archive_dir: archiveDir,
          reason: archiveChain.reason,
          message: archiveChain.reason === 'symlink_ancestor'
            ? 'Archive directory parent chain contains a symbolic link (symlinks refused).'
            : `Cannot traverse archive directory "${archiveDir}".`,
          action_authorized: false,
        };
      }
      await fs.promises.mkdir(archiveDir, { recursive: true, mode: 0o700 });
      const archDirStat = await fs.promises.lstat(archiveDir);
      if (!archDirStat.isDirectory() || archDirStat.isSymbolicLink()) {
        return {
          status: 'rejected',
          code: 'KDNA_ACTIVATE_SYMLINK_REFUSED',
          archive_dir: archiveDir,
          message: 'Archive directory must be a real directory (symlinks refused).',
          action_authorized: false,
        };
      }

      const slug = sanitizeFilenameSegment(targetAssetId ?? path.basename(resolvedTarget, '.kdna'));
      const verSeg = sanitizeFilenameSegment(targetVersion ?? '0.0.0');
      const shortHex = previousA.slice('sha256:'.length, 'sha256:'.length + 12);
      const archiveFile = path.join(archiveDir, `${slug}-${verSeg}-${shortHex}.kdna`);
      if (!isPathInsideRoot(archiveDir, archiveFile)) {
        return {
          status: 'rejected',
          code: 'KDNA_ACTIVATE_SYMLINK_REFUSED',
          archive_dir: archiveDir,
          message: 'Archive backup path escaped the target archive directory.',
          action_authorized: false,
        };
      }

      let archiveAlreadyPresent = false;
      try {
        const aStat = await fs.promises.lstat(archiveFile);
        if (aStat.isSymbolicLink() || !aStat.isFile()) {
          return {
            status: 'rejected',
            code: 'KDNA_ACTIVATE_ARCHIVE_CONFLICT',
            archive_file: archiveFile,
            message: `Archive path "${archiveFile}" exists and is not a regular file.`,
            action_authorized: false,
          };
        }
        const existingArchBytes = await readBoundedFile(archiveFile, ACTIVATE_ASSET_LIMIT, 'KDNA_ACTIVATE_ARCHIVE_CONFLICT', assertActive);
        if (sha256Prefixed(existingArchBytes) !== previousA) {
          return {
            status: 'rejected',
            code: 'KDNA_ACTIVATE_ARCHIVE_CONFLICT',
            archive_file: archiveFile,
            message: `Archive path "${archiveFile}" already exists with conflicting bytes.`,
            action_authorized: false,
          };
        }
        archiveAlreadyPresent = true;
      } catch (err) {
        if (!err || err.code !== 'ENOENT') throw err;
      }

      if (!archiveAlreadyPresent) {
        await writeAtomicFile(archiveFile, targetBytes, 0o400, assertActive);
      } else {
        try { await fs.promises.chmod(archiveFile, 0o400); } catch { /* already 0o400 */ }
      }

      previousInfo = {
        asset_id: targetAssetId,
        ...(targetAssetUid ? { asset_uid: targetAssetUid } : {}),
        asset_version: targetVersion,
        artifact_digest: previousA,
        archived_to: archiveFile,
        archive_mode: '0400',
        archive_reused: archiveAlreadyPresent,
      };
    }

    // 4. Atomic same-filesystem stage + rename swap onto --target
    const targetMode = candidateLocked ? 0o600 : 0o644;
    await writeAtomicFile(resolvedTarget, incomingBytes, targetMode, assertActive);

    const postBytes = await readBoundedFile(resolvedTarget, ACTIVATE_ASSET_LIMIT, 'KDNA_SAVE_FAILED', assertActive);
    const verifiedA = sha256Prefixed(postBytes);
    if (verifiedA !== candidateA) {
      return {
        status: 'rejected',
        code: 'KDNA_SAVE_FAILED',
        reason: 'post_rename_digest_mismatch',
        expected_a: candidateA,
        observed_a: verifiedA,
        action_authorized: false,
      };
    }

    return {
      status: isRestore ? 'restored' : 'activated',
      mode: isRestore ? 'restore' : 'activate',
      source_file: incomingFile,
      target: {
        file: targetFile,
        bytes: incomingBytes.length,
        mode: candidateLocked ? '0600' : '0644',
        locked: candidateLocked,
        asset_id: candidateAssetId,
        ...(candidateAssetUid ? { asset_uid: candidateAssetUid } : {}),
        asset_version: candidateVersion,
        artifact_digest: verifiedA,
      },
      previous: previousInfo,
      system_warnings: candidateSysWarnings,
      diff_summary: diffSummary,
      affected_by_change: affected,
      action_authorized: false,
    };
  } finally {
    try { await fs.promises.unlink(lockPath); } catch { /* ignore */ }
  }
}

module.exports = {
  parseStrictSemver,
  compareSemver,
  writeAtomicFile,
  activateAsset,
};
