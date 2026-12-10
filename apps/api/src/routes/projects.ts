import { Router } from "express";
import { z } from "zod";
import { requireAuth, type AuthedRequest } from "../auth/sessions.js";
import { toId } from "../db/repo.js";
import { h } from "../lib/http.js";
import { deleteFilesQuietly } from "../storage/fileStore.js";
import * as S from "./serialize.js";

export const projectsRouter = Router();
projectsRouter.use(requireAuth);

const Name = z.object({ name: z.string().trim().min(1, "Give the project a name.").max(80, "Project names can be up to 80 characters.") });

projectsRouter.get(
  "/",
  h<AuthedRequest>(async (req, res) => {
    const list = await req.repo.listProjects();
    res.json({ projects: list.map((p) => S.project(p.project, p.documents, p.chats)) });
  }),
);

projectsRouter.post(
  "/",
  h<AuthedRequest>(async (req, res) => {
    const { name } = Name.parse(req.body ?? {});
    const p = await req.repo.createProject(name);
    res.status(201).json({ project: S.project(p, 0, 0) });
  }),
);

projectsRouter.patch(
  "/:id",
  h<AuthedRequest>(async (req, res) => {
    const { name } = Name.parse(req.body ?? {});
    await req.repo.renameProject(toId(String(req.params.id)), name);
    res.json({ ok: true });
  }),
);

/** Hard delete: the project, its documents and files, its chats and answers. */
projectsRouter.delete(
  "/:id",
  h<AuthedRequest>(async (req, res) => {
    const keys = await req.repo.deleteProject(toId(String(req.params.id)));
    await deleteFilesQuietly(keys);
    res.json({ ok: true });
  }),
);
