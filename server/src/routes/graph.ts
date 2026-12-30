/**
 * Graph routes — replaces the old multi-project routes/projects.ts
 * entirely (round 32 re-scope: one server instance, one project, the
 * directory `cascade` was launched in). Everything here is scoped to the
 * single ProjectRoot passed in at server startup (see cli.ts), never a
 * `:project` URL param — there is no other project to accidentally reach.
 */
import { Router } from 'express';
import type { ProjectRoot } from '../project.js';
import { PathSafetyError } from '../pathSafety.js';
import { formatCompactJSON } from '@cascade/contracts';
import { writeFileAtomic } from '../atomicWrite.js';
import { GraphConflictError, revisionOf } from '../graphSave.js';
import { autoCommit, listFileVersions, isFileDirty, readFileAtVersion } from '../git.js';
import fs from 'node:fs/promises';
import path from 'node:path';

// Headers, not a digest made in the page: crypto.subtle is missing on plain-http tailnet addresses.
const REVISION_HEADER = 'X-Cascade-Revision';
const BASE_HEADER = 'X-Cascade-Base-Revision';

function handleError(res: import('express').Response, err: unknown) {
  if (err instanceof PathSafetyError) {
    res.status(400).json({ error: err.message });
    return;
  }
  const code = (err as NodeJS.ErrnoException)?.code;
  if (code === 'ENOENT') {
    res.status(404).json({ error: 'not found' });
    return;
  }
  console.error('[graph route] error:', err);
  res.status(500).json({ error: String(err) });
}

export function createGraphRouter(project: ProjectRoot): Router {
  const router = Router();

  // List every *.cascade file at the project root — may be one (the
  // common case) or several (a project can have more than one graph,
  // e.g. multiple conversation/scene files side by side).
  router.get('/', async (_req, res) => {
    try {
      res.json({
        root: project.root,
        isGitRepo: project.isGitRepo,
        graphs: await project.listGraphFiles(),
        default: await project.resolveDefaultGraph(),
      });
    } catch (err) {
      handleError(res, err);
    }
  });

  router.get('/:filename', async (req, res) => {
    try {
      const content = await project.readGraph(req.params.filename);
      res.set(REVISION_HEADER, revisionOf(content)).type('application/json').send(content);
    } catch (err) {
      handleError(res, err);
    }
  });

  // A save names the revision it was made from. One that names none comes from
  // a tab opened before Studio did this: it may create a file, but it cannot
  // know whether it would overwrite someone, so it never replaces one.
  router.put('/:filename', async (req, res) => {
    const base = req.get(BASE_HEADER) || null;
    try {
      const graphData = req.body;
      graphData.metadata = graphData.metadata || {};
      graphData.metadata.modified = new Date().toISOString();
      const compact = formatCompactJSON(JSON.stringify(graphData, null, 2), 2);
      const { revision } = await project.writeGraph(req.params.filename, compact, base);
      try {
        const { committed, sha } = await autoCommit(
          project.root,
          saveCommitMessage(req.params.filename),
          [req.params.filename]
        );
        res.json({ ok: true, revision, committed, sha });
      } catch (err) {
        // The file is saved. An error here would leave Studio on the old
        // revision, and its next save would conflict with this one.
        console.error('[graph route] saved but not committed:', err);
        res.json({ ok: true, revision, committed: false, warning: `Saved, but not added to the version history: ${err instanceof Error ? err.message : err}` });
      }
    } catch (err) {
      if (err instanceof GraphConflictError) {
        const name = req.params.filename;
        res.status(409).json({ error: base
          ? `${name} changed on disk since it was opened; nothing was written.`
          : `${name} already exists, and this Studio tab cannot tell whether it changed; nothing was written. Use File > Save As to keep your work, then reload the tab.` });
        return;
      }
      handleError(res, err);
    }
  });

  // The Studio workspace for one graph: panel layout, which viewers exist and
  // what each is pinned to. A sidecar beside the document
  // (`<name>.workspace.json`) rather than browser storage, which is keyed by
  // origin: kuro, localhost and 127.0.0.1 are three different stores, and every
  // project served on the same host:port shared one. Never auto-committed —
  // it is how the desk is arranged, not part of the work.
  //
  // No sidecar yet is the normal state of every graph until its first save, so
  // it answers 200 with `null` rather than 404: a 404 prints red in the
  // browser console on every first open. 404 stays for a graph that does not
  // exist.
  router.get('/:filename/workspace', async (req, res) => {
    try {
      const target = workspacePath(project, req.params.filename);
      await fs.access(project.resolve(req.params.filename));
      let content: string;
      try {
        content = await fs.readFile(target, 'utf-8');
      } catch (err) {
        if ((err as NodeJS.ErrnoException)?.code === 'ENOENT') { res.json(null); return; }
        throw err;
      }
      res.type('application/json').send(content);
    } catch (err) {
      handleError(res, err);
    }
  });

  router.put('/:filename/workspace', async (req, res) => {
    try {
      const body = req.body;
      if (!body || typeof body !== 'object' || Array.isArray(body) || !body.layout || typeof body.layout !== 'object') {
        res.status(400).json({ error: 'a workspace is an object with a layout' });
        return;
      }
      // `?slot=failed` keeps a workspace that could not be restored, so the
      // default layout that replaces it never overwrites the only copy.
      const slot = req.query.slot === 'failed' ? 'failed' : null;
      const target = workspacePath(project, req.params.filename, slot);
      await writeFileAtomic(target, JSON.stringify(body, null, 1));
      res.json({ ok: true, file: path.basename(target) });
    } catch (err) {
      handleError(res, err);
    }
  });

  // Version history for one graph — every commit that touched it, newest
  // first, plus whether the file on disk has changes no version holds yet.
  router.get('/:filename/versions', async (req, res) => {
    try {
      const filename = req.params.filename;
      if (!filename.endsWith('.cascade')) {
        res.status(400).json({ error: `not a .cascade file: ${filename}` });
        return;
      }
      // Resolve for the path-safety check; the git commands want the
      // repo-relative name, not the absolute one.
      project.resolve(filename);
      res.json({
        isGitRepo: project.isGitRepo,
        dirty: await isFileDirty(project.root, filename),
        versions: await listFileVersions(project.root, filename),
      });
    } catch (err) {
      handleError(res, err);
    }
  });

  // One past version's contents. Restoring is a client-side act: it loads
  // this into the editor as unsaved work, so saving it forward becomes the
  // next version. Nothing here rewrites history.
  router.get('/:filename/versions/:sha', async (req, res) => {
    try {
      const filename = req.params.filename;
      if (!filename.endsWith('.cascade')) {
        res.status(400).json({ error: `not a .cascade file: ${filename}` });
        return;
      }
      project.resolve(filename);
      if (!/^[0-9a-fA-F]{4,40}$/.test(req.params.sha)) {
        res.status(400).json({ error: `not a commit hash: ${req.params.sha}` });
        return;
      }
      const content = await readFileAtVersion(project.root, filename, req.params.sha);
      res.type('application/json').send(content);
    } catch (err) {
      handleError(res, err);
    }
  });

  return router;
}

/** `<stem>.workspace.json` beside `<stem>.cascade`, confined to the project. */
function workspacePath(project: ProjectRoot, filename: string, slot: 'failed' | null = null): string {
  if (!filename.endsWith('.cascade') || filename !== path.basename(filename)) {
    throw new PathSafetyError(`not a .cascade file: ${filename}`);
  }
  const stem = filename.slice(0, -'.cascade'.length);
  return project.resolve(`${stem}.workspace${slot ? `.${slot}` : ''}.json`);
}

/**
 * What a save says in Version History.
 *
 * Every save used to commit "Update <file>", so the history was a column of
 * identical rows and the only way to tell one version from another was its
 * position. The time makes each entry legible at a glance, which is what the
 * list is for; the date is already in the commit itself.
 */
export function saveCommitMessage(filename: string, at = new Date()): string {
  const time = at.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit', hour12: false });
  return `Saved ${filename} ${time}`;
}
