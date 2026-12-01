# Third-party review before re-integration — 2026-10-07

Purpose: before the harness (`runtime/`) is folded into this app and re-pointed, check that
what we depend on is current and not known-vulnerable. This is a first pass; its limits are
listed at the end. Versions are as installed/declared on 2026-10-07; "latest" is from the
package registry the same day.

## 1. The desktop app (npm)

`npm audit`: **33 findings — 2 critical, 22 high, 9 moderate.**

| Dependency | Installed | Latest | Why it matters |
| --- | --- | --- | --- |
| **electron** | **31.7.7** | 44.6.0 | 13 majors behind; out of the supported window. The audit lists ASAR-integrity bypass among others. The app loads remote pages (browser pane) and runs a PTY, so an old Chromium is the most exposed thing we ship. |
| electron-updater | 6.8.9 | — | Audit flags it through `builder-util-runtime` (cross-origin redirect can leak an Authorization header). It ships in the app. |
| electron-builder | 24.13.3 | 26.15.3 | Carries the two criticals (`tar` hardlink path traversal, `shell-quote` command injection). Build-time tooling: not in the shipped app, but it runs on the machine that builds the installer. |
| tailwindcss | 3.4.19 | 4.3.3 | `braces` / `micromatch` / `chokidar` ReDoS-class findings; build-time only. |
| react / react-dom | 18.3.1 | 19.3.0 | No finding; a major behind. |
| node-pty, xterm | 1.1.0, 5.3.0 | — | Not flagged by the audit. |

Reading: the *shipped* risk is Electron (+ updater). The criticals are in build tooling.
Inference from the first 25 audit lines, not a full triage of all 33.

## 2. The harness (`runtime/agents`, Python)

- **Nothing is pinned.** `execution_plane/Dockerfile` installs ~45 packages with no versions, so
  every image build is different and an audit result is only true for the build date.
- **`phidata` is abandoned.** Last release 2025-01-30 (v2.7.10); the project continued as
  `agno` (now 3.1.1, released 2026-10-02). The harness has **54 `from phi…` imports across
  23 files**, and the Dockerfile **hand-patches phidata inside site-packages** with `sed`
  (a KeyError on Ollama tool types). An unmaintained framework plus a private patch is the
  largest long-term risk in this list. `agno` is already imported in 4 places.
- **The image installs a training stack it should not need to serve chat**: `unsloth`, `trl`,
  `transformers`, `diffusers`, `peft`, `accelerate`, `streamlit`, `opencv`, `scipy`. Size and
  attack surface; the training workers are separate services.
- **`pip install mempalace` (the upstream PyPI package) is in the image but nothing imports
  it** (searched `agents/`, `tests/`, `mempalace/`). Dead dependency, and a supply-chain
  surface for no use. Remove it.
- **`docker` SDK + the host `docker.sock` mount** (via a socket proxy) means a compromised
  harness can start containers. Acceptable for a trusted single user, but it should be a
  deliberate choice, scoped to what the proxy allows.
- Versions of note on the registry today: `mcp` 2.3.0 (MemPalace's own service pins `<2.0`),
  `langfuse` 4.17.0, `ollama` 0.6.3.

## 3. MemPalace

Two different things share the name:

- **Upstream `MemPalace/mempalace`** — MIT, ~59k stars, PyPI `mempalace` **3.10.0** (GitHub
  `develop` badge says 3.11.0). Local-first memory: ChromaDB by default, optional `sqlite_exact`,
  `rust_exact`, Milvus, Qdrant, **pgvector**. Interfaces: CLI, Python library, **MCP over stdio
  (45 tools)**. Data model: wings / rooms / drawers, plus a SQLite temporal knowledge graph.
  **No REST server**, no auth/multi-user. Docker image `ghcr.io/mempalace/mempalace`. Core
  dependencies are light (chromadb, huggingface-hub, numpy, tokenizers, pyyaml). Official sources
  only: the GitHub repo, PyPI, mempalaceofficial.com (the project warns about impostor sites).
- **Ours — `runtime/mempalace`** — a separate FastAPI service ("MemPalace — Hierarchical Semantic
  Memory Service for Agent Swarm", v0.1.0): REST `/v1/memories…`, Postgres + pgvector, Alembic,
  memories / domains / agent snapshots / team memories, entity graph. Code is current across both
  repos (last commit 2026-07-09); the **deployed instance is behind it** (missing the
  pending-extractions queue routes; needs migration `0004`).

They are not API-compatible. The app today calls ours.

**Decision to make:** keep ours and port it to an embedded store, or adopt upstream as the memory
engine (a Python library the harness can import, SQLite/Chroma backend, no Postgres, no separate
service) behind a thin adapter for what the app needs. Adoption removes the port and the Postgres
dependency but changes the data model, needs a migration of existing memories, and drops features
that only ours has (opt-in vault federation, the pending-extractions queue) unless re-built.
Not yet verified: upstream's Python API surface (its docs are on mempalaceofficial.com), the
"non-loopback HTTP requires a token" release note (suggests an HTTP mode the README does not
mention), and the cost of the first-run embedding-model download.

### 3a. Spike: upstream MemPalace 3.10.0 as an in-process library (2026-10-07)

Installed in a throwaway virtualenv (Python 3.11) and driven from a script; nothing in the repos changed.

**Worked, in-process, no server:** `mempalace.mcp_server.tool_*` functions — `add_drawer` (~0.1 s),
`search` (~0.05 s, wing/room/date filters, similarity scores), `check_duplicate`, `get/update/delete/
list_drawers`, `kg_add` / `kg_query` (temporal: `valid_from`/`valid_to`, `as_of`, historical vs current
facts, provenance fields `source_closet`/`source_file`). Search ranked the right entry first on 3 of 3
queries (a tiny sample, not a quality benchmark). 4 entries = 368 KB on disk.

**Costs and facts:**
- Default embedder is a local MiniLM ONNX model on CPU; first run populated a **166 MB** cache
  (`~/.cache/chroma`). The embedder is configurable by env (`MEMPALACE_EMBEDDING_API_URL/MODEL`,
  OpenAI-compatible), so it can point at the Ollama the app already configures.
- Storage is selected by `MEMPALACE_BACKEND` (chroma default; `sqlite_exact`, `rust_exact`, pgvector,
  qdrant, milvus). Palace location by `MEMPALACE_PALACE_PATH`. All env-driven, so the app can set them.
- Core dependencies installed: chromadb 1.5.9, onnxruntime 1.30, tokenizers, numpy, huggingface-hub.

**Corrections to the earlier web-page summary:** upstream is not verbatim-only. It ships
`general_extractor` (keyword/pattern extraction of decisions, preferences, milestones, problems,
emotional notes; **no LLM**), an LLM provider layer (`llm_client`: Ollama, OpenAI-compatible,
Anthropic) used by `llm_refine` (entity refinement) and `closet_llm` (index generation), a
`convo_miner`, and a **write daemon with a job queue** (`daemon`/`service`). None of these
is the same as our LLM fact distillation + entity/relation extraction, which would stay as a
layer on top; whether `llm_refine`/`closet_llm` cover part of it is not yet evaluated.

**Gaps found:**
- **No "pinned" concept** (the app's MemoryView pins memories). Needs a mapping (a room, or
  collection metadata) — not provided by `update_drawer` (content/wing/room only).
- The `tool_*` functions are the MCP server's handlers, i.e. a semi-internal surface. The
  documented Python API is `search_memories`, `MemoryStack`, `KnowledgeGraph`. Wrap whichever we use in
  one adapter module and pin the version.
- Our model (owner, domain, score, agent snapshots, team memories) has no direct equivalent;
  single-user makes `owner` moot, `domain` → room is natural, snapshots/team memories need a decision.
- Not tested: concurrent writers (several harness workers), the daemon queue, a few thousand
  entries, Docker/bundled packaging, and migrating real memories.

### 3b. Embedding model comparison on the real memories (2026-10-07)

**Method.** Corpus: the 690 live memories (read-only export; short distilled facts, median 102
characters). Queries: 150 paraphrased questions, one per sampled memory, written by the local
`llama3.2:3b` and told not to reuse the memory's wording. A hit is the source memory (exact
duplicates count as the same answer). Cosine similarity over the whole corpus. Everything ran
locally on the CPU; nothing was written to the live service or the repos.

| Model (dim) | Hit@1 | Hit@5 | MRR | Embed speed | Notes |
| --- | --- | --- | --- | --- | --- |
| MiniLM, upstream default (384) | 0.433 | 0.707 | 0.555 | 55 docs/s, 20 ms/query | English-only |
| nomic-embed-text via Ollama, no prefix (768) | 0.453 | 0.787 | 0.589 | 33 docs/s | **what runs today** |
| nomic-embed-text, its recommended prefixes | 0.420 | 0.713 | 0.555 | 33 docs/s | prefixes made it worse |
| EmbeddingGemma 1 q8, upstream-style symmetric prefix (384) | 0.493 | 0.787 | 0.618 | 22 docs/s, 114 ms | what upstream's built-in v1 option would give |
| EmbeddingGemma 1 q8, retrieval prefixes (768) | 0.540 | 0.873 | 0.680 | 23 docs/s, 112 ms | |
| **EmbeddingGemma 2 q4, retrieval prefixes (768)** | 0.540 | 0.853 | 0.676 | 18 docs/s, 37 ms | 174 MB |
| EmbeddingGemma 2 q4, symmetric prefix (768) | 0.507 | 0.840 | 0.649 | 18 docs/s | |
| EmbeddingGemma 2 q4, no prefix (768) | 0.533 | 0.793 | 0.653 | 20 docs/s | |
| **EmbeddingGemma 2 q4, retrieval prefixes, truncated to 384** | 0.547 | 0.853 | 0.678 | 19 docs/s, 34 ms | half the storage, same quality |
| EmbeddingGemma 2 q4, truncated to 256 | 0.507 | 0.847 | 0.646 | | small loss |
| EmbeddingGemma 2 q4, truncated to 128 | 0.440 | 0.767 | 0.573 | | too lossy |
| EmbeddingGemma 2 int8, retrieval prefixes (768) | 0.547 | 0.840 | 0.675 | 13 docs/s, 222 ms | 313 MB, no better than q4 |

**Reading it.** (1) The Gemma models beat both MiniLM and today's nomic: about +9 points hit@1
and +7 to +9 points hit@5 over nomic. (2) Version 1 and 2 are indistinguishable on this data
(MRR 0.680 vs 0.676); with 150 queries the error bar is roughly +/-4 points, so differences
under that are noise. Version 2's advantages (longer context, better code retrieval, smaller and
faster per query than v1 q8) do not show on short facts. (3) Prefixes matter: the documented
asymmetric retrieval prefixes beat a single symmetric one by about 3 to 6 MRR points, so using
upstream's built-in v1 option leaves quality on the table. (4) 384 dimensions is as good as 768.
(5) q4 is as good as int8, smaller and faster.

**Limits.** Synthetic questions from a 3B model; one user's data; small sample; no long
documents; 570m and 740m variants not tested; speeds are CPU timings on this machine.

**Findings that matter for the build.**
- Upstream's built-in `embeddinggemma` loader **fails on this Windows machine**: onnxruntime
  1.30 refuses model data files reached through the Hugging Face cache links ("External data path
  escapes model directory"). Anything using it needs a plain-folder load or a pinned older
  onnxruntime.
- `embeddinggemma-2` cannot be pulled into the installed Ollama (0.34.0 answers "requires a newer
  version of Ollama"). The ONNX build (`onnx-community/embeddinggemma-2-ONNX`, Apache-2.0,
  updated 2026-10-06) runs in-process; its text graph still demands empty image/video/audio inputs.
- Ollama on this machine currently has `qwen3:14b` resident with **0 MB in VRAM**, i.e. generating on
  the CPU, so anything served through Ollama competes for the CPU as well. Not investigated.
- The live service's search endpoint **writes** (bumps an access counter), so read-only work must
  use the layout/room listing endpoints.

### 3c. Longer, more complex passages, and the multimodal question (2026-10-07)

**Why a second test.** 3b used one-sentence distilled facts. Upstream stores conversations verbatim
in chunks of **800 characters with 100 overlap** by default (configurable), so what gets embedded
is longer and messier. Corpus here: the repo's own planning documents (9 files, dense technical
prose with tables), chunked like upstream. Questions: written by the local `llama3.2:3b` from the
chunk (800 set) or from a random 600-character window inside a 3000-character chunk (long set, a
deliberately harder "detail buried in a long passage" case). Same metrics, same machine.

| Model | 800 chars (~194 tokens), 582 chunks, 100 questions: Hit@1 / Hit@5 / MRR | 3000 chars (~783 tokens), 151 chunks, 80 questions: Hit@1 / Hit@5 / MRR |
| --- | --- | --- |
| MiniLM (384, 256-token limit) | 0.390 / 0.590 / 0.487 | 0.113 / 0.275 / 0.205 |
| nomic-embed-text via Ollama (today) | 0.440 / 0.620 / 0.537 | 0.188 / 0.438 / 0.309 |
| EmbeddingGemma 1 q8, upstream-style (384, symmetric) | 0.500 / 0.700 / 0.601 | 0.200 / 0.512 / 0.359 |
| EmbeddingGemma 1 q8, retrieval prefixes (768) | 0.500 / 0.800 / 0.635 | 0.263 / 0.512 / 0.397 |
| **EmbeddingGemma 2 q4, retrieval prefixes (768)** | **0.540 / 0.810 / 0.662** | **0.300 / 0.662 / 0.455** |
| EmbeddingGemma 2 q4, retrieval prefixes (384) | 0.520 / 0.800 / 0.646 | 0.287 / 0.588 / 0.434 |
| EmbeddingGemma 2 q4, retrieval prefixes (256) | 0.460 / 0.780 / 0.600 | 0.263 / 0.562 / 0.404 |

Speed on this CPU (docs per second): 800-char chunks: MiniLM 69, nomic via Ollama 10, Gemma 1 q8 9,
Gemma 2 q4 5. 3000-char chunks: MiniLM 34, nomic 1.8, Gemma 1 1.6, Gemma 2 0.9.

**Corrections to 3b.**
- "384 dimensions loses nothing" held for one-line facts only. On longer text 384 costs about 1.5 to
  2 MRR points against 768 and 256 costs about 6. Storage is not the constraint at this scale
  (768 floats is 3 KB per chunk), so **default to 768**; 384 stays an option.
- Version 2 was tied with version 1 on short facts but is **ahead on longer text** (MRR 0.662 vs 0.635
  at 800 characters; 0.455 vs 0.397 at 3000). Its lead over today's nomic grows with length (+10 points
  hit@1 and +19 points hit@5 at 800 characters).

**New findings.**
- **Chunk size matters more than the model.** Every model collapses on 3000-character chunks (best
  hit@1 0.30 against 0.54 at 800). A large context window is not a reason to store large chunks.
  Keep upstream's ~800 characters, and consider testing smaller ones.
- MiniLM's 256-token limit leaves it blind to most of a long chunk (0.205 MRR on the long set).
- Cost: the better models are slower. Gemma 2 q4 embeds about 5 chunks per second at 800 characters on
  this CPU, 14 times slower than MiniLM. A long conversation of 40 chunks takes about 8 seconds, so
  embedding belongs in a background queue, never in the chat path. Faster runtimes (fp32, DirectML,
  a thread cap) were not tried.

**Multimodal.** The ONNX build is modular: image, video and audio encoders (vision q4 109 MB, audio q4
189 MB) each output 512-dimension features that feed the **same text model** through the
`image_features` / `video_features` / `audio_features` inputs we filled with empty arrays. So there
is one text tower, and the 270m / 440m / 570m / 740m variants are that tower plus encoders
(270 + 170 vision + 300 audio is about 740). Consequences, from the architecture only, **not yet
verified** (image preprocessing was not built): choosing the text-only path now should not lock images
or audio out later, and text vectors already stored should stay valid when an encoder is added. The
encoders can be downloaded on demand, which fits the acquire-only-what-is-used rule. Upstream
MemPalace stores text only, so image memories would need captions or a way to insert vectors
directly; that is a later feature. Record the embedder identity (model, revision, dimension) on the
palace so a change is detected.

**Limits.** Synthetic questions from a 3B model; planning documents rather than real conversations; one
chunker; small samples (error bar roughly +/-5 points, so v1 versus v2 on the 800 set is suggestive,
not proven); the long set tests detail-in-a-long-chunk, a hard case on purpose.

### 3d. Concurrency and scale with the real embedder (2026-10-07)

Setup: upstream MemPalace 3.10.0 with EmbeddingGemma 2 (q4) installed through `memex_memory`, on the
shared desktop (other software keeping the CPU busy). Script: `conc_real.py` (kept in the session
scratchpad, not in the repo).

| Scenario | Result |
|---|---|
| 1 writer thread + 2 searching readers, 40 writes, **upstream calls serialised** | 40/40 stored, 0 errors, write p50 0.17 s, read p50 0.13 s |
| 8 writer threads + 2 readers, 120 writes, **serialised** | 120/120 stored, 0 errors, 7.5 writes/s, write p50 1.0 s, reads p50 1.0 s (they queue behind writes) |
| Same, **not serialised** (threads calling upstream directly) | **Deadlock.** One run hung 43 minutes at 0 % CPU; stack dumps show one thread rebuilding the Chroma client while another queries it |
| 3 processes writing the same palace | Refused, not corrupted: upstream's palace lock answers "palace ... is held by PID N". Only the lock holder wrote (3 of 91 stored) |
| One writer, palace grown to 2,000 entries | add p50 0.10 s -> 0.13 s, search p50 about 40 ms (p95 under 70 ms), 13 MB on disk. No degradation at this size |

**Findings that change the design**

1. **Upstream is not thread-safe for concurrent tool calls.** Its session layer compares the palace
   database's modification time on every call; its own write changes it, so almost every call after a
   write rebuilds the whole Chroma client (121 rebuilds for 121 writes). Two threads doing that at
   once deadlock. Rule: *every upstream call goes through one lane inside our service* (one lock now;
   a lane with searches ahead of queued writes next, since searches currently wait about a second behind
   a busy writer). The rebuild itself is cheap at this size; watch it as the palace grows (2,000 entries
   showed no change in add latency).
2. **One process owns the palace.** Agents never open the palace themselves; they call the service. Upstream's
   holder lock makes a violation a clear error, not damage.
3. **Chroma rebuilds our embedding function from its saved config about ten times per read or write.**
   Each rebuild used to create a scheduler thread (about 1,000 threads after ~100 operations) and could
   have loaded a second copy of the model. Fixed: the scheduler starts its worker on first use, and
   `build_from_config` returns the installed instance. Regression tests added.
4. **Embedding is not the bottleneck at this scale.** With the lane in place, 8 writers reach about 7.5
   writes a second; the single embedding worker stayed ahead of the writers (no document waited long).

**Not yet tested:** a real 700-entry import (migration of the live memories, dry run first); long
(multi-chunk) documents under write load; the Docker image; multiple embedding-model threads on a quiet
machine; palace sizes beyond 2,000 entries. The runtime tuning numbers behind the scheduler defaults
(threads, batch size, token budget) were measured on the real model earlier in this session but were not
saved in a table; re-run `bench_rt.py` / `bench_budget.py` if they need to be quoted.

### 3e. Migration dry run on the real memories, and the search blend (2026-10-07)

Nothing live was touched: the 690 exported memories were planned and written into a scratch palace
(`runtime/agents/memex_memory/migrate.py`), then searched with the 150 paraphrased questions from 3b.

**The plan.** 690 memories become 621 entries: 69 are exact duplicates (same owner, project, type and text). None were empty.
(The first run of this plan said 619 and 71: it ignored the owner and the letter case when matching, so it merged
two memories that were not duplicates. Fixed and re-counted; the retrieval numbers below were measured on the
619-entry palace and re-confirmed on the final 621 in the next section.) Wing is the memory's
project (else its domain), room is its memory type, `added_by` is the writing agent, and the original id travels
as the entry's source, so every migrated memory traces back and a re-run can skip what is there. Owner, team,
pinned, access count and full metadata have no place in upstream; they are returned with the plan for the
sidecar store. 4 memories are longer than the embedder reads (2,000 characters); upstream splits them into
chunks, which is why the palace holds 633 entries for 619 memories (14 extra chunks).

**The import.** 619 of 619 stored, 0 failures, 73 s (8.5 a second) through the lane; search p50 40 ms.

**A scare, and what it was.** Searching through upstream's own `tool_search` scored recall@1 0.22, recall@5
0.53, far below 3b (0.54 / 0.85). Ranking the same palace by vector similarity alone gave 0.54 / 0.88 (MRR
0.67), identical to 3b: the migration and the embedder were fine. The difference is upstream's re-rank, which
blends vector similarity (weight 0.6) with a keyword score (0.4) that is rescaled within the top candidates, so
on questions that share few words with the answer it mostly adds noise.

| Vector / keyword weight | Paraphrased questions (MRR) | Exact-term queries (MRR) |
|---|---|---|
| 0.6 / 0.4 (upstream default) | 0.32 | **0.90** |
| 0.8 / 0.2 | 0.39 | 0.90 |
| 0.9 / 0.1 | 0.50 | 0.90 |
| **0.95 / 0.05 (our default)** | 0.58 | 0.88 |
| 1.0 / 0.0 (vector only) | **0.67** | 0.75 |

The exact-term set is 150 queries made of each memory's three rarest words, the way a person types a name or an
identifier. Each weight helps one kind of query and hurts the other, so 0.95 / 0.05 is the best average, not a
win on both. `palace.RETRIEVAL_BLEND` applies it; a user's own `MEMPALACE_HYBRID_*` setting wins. A better fix
than a fixed weight is to give the keyword score a say only when the query actually shares distinctive words
with a candidate; that would need our own re-rank and is noted as follow-up, not done.

**Caveats.** Both query sets are synthetic (one LLM-written, one extracted), 150 queries each, so differences of
a few points are noise (about +/-4). Real agent queries are a mix; revisit with logged queries once the service runs.

### 3f. The memory service end to end (2026-10-07)

What now exists in `runtime/agents/memex_memory/`: `scheduler.py` (one embedding worker, questions first),
`embedder.py` (EmbeddingGemma 2), `palace.py` (the two upstream hooks and the search blend), `lane.py` (one thread
for every upstream call; searches first, but after 8 in a row a waiting write goes; bounded write backlog),
`service.py` (the one door to the palace), `store.py` (SQLite sidecar: records, audit, team scratchpad,
extraction queue), `memories.py` (create/search/edit/delete keeping both sides in step), `distill.py` (LLM
extraction ported from the old service, plus the queue), `migrate.py` (plan and adopt), `api.py` (the HTTP routes
the app and harness already call). 83 tests (82 pass with MemPalace 3.10.0, 1 more runs only with the model files present); on an older MemPalace
49 still run and the rest skip.

Dry run through the HTTP API with the real embedder, adopting all 690 exported memories into a scratch location:

| Check | Result |
|---|---|
| Adopted | 621 of 621, 0 failures, 75 s; original ids, owners, dates and access counts kept |
| Paraphrased questions (150) | recall@1 0.46, recall@5 0.82, MRR 0.60; search p50 55 ms, p95 74 ms |
| Exact-term queries (150) | recall@1 0.81, recall@5 0.97, MRR 0.88; p50 47 ms |
| Palace lane | 621 writes, 300 searches, 0 errors, longest wait 16 ms |

**Decisions for the owner of the data.** The memories sit under three owners: `misterobots` (391 after dedupe)
and two long hashed ids (222 and 8). A search that names one owner will not see the others. They are migrated as
they are; folding the hashed ids into one owner is a choice for the user, not for the migration.

**Found on the way.** If the model is unreachable, the old service's queue marked a conversation processed with
nothing stored. Here the model being unreachable is an error (the conversation stays queued, the live endpoint
answers 503 with Retry-After), and "the model answered, nothing worth keeping" is a normal empty result.

**Not done yet.** Entity and relation extraction into the knowledge graph (the old `/v1/entities`,
`/v1/palace/graph` and palace-layout viewer routes), agent snapshots, mounting the router in `main.py`, the
Docker image, and the real migration of the live memories (needs a backup and the user's go-ahead).

### 3g. Consolidation, backup, knowledge graph and mounting (2026-10-07)

**Backup.** The live service runs on another machine (`192.168.2.102:8200`), so a database dump cannot be taken from
here. What was taken, with GET requests only (no searches, so no access counts changed), is a complete API-level
export in `~/.memex/backups/mempalace-20261007-145604/`: 692 memories with every field, the audit trails, 622
entities, the entity graph (500 relations), extraction audit, and a manifest with checksums. It has no embeddings
and no database internals. **A real dump (`pg_dump`) still has to be run on that host before anything is retired.**
The typed room listing the export relies on cannot reach memories of type `preferences`; two were found with a
hall-agnostic read, and the total now matches the service's own count (692).

**Consolidation.** The user confirmed the two hashed owner ids were Memex test sessions, so all three owners are
folded into `misterobots` (231 memories re-owned; each keeps its old owner in `metadata.migrated_from_owner`;
nothing deleted). 692 memories become 622 after folding 70 exact duplicates.

**The new store** (`~/.memex/memory/`, built by `runtime/tools/migrate_memories.py`; the live service was not
touched and nothing points at the new store yet): 622 memories in 636 palace entries (4 long memories are
chunked), one owner, 128 s to write.

**Knowledge graph.** The live service already held 622 entities and 500 relations (extracted 2026-06-07 and
2026-07-08 by a 14B model), so that graph was imported with its ids instead of re-extracted. It had never seen the
231 folded memories or 4 newer ones, so those 235 were run through the local `llama3.2:3b` (21 min, 47 batches,
0 failed). Result: 884 entities, 773 relations, 722 edges, 265 communities (a sparse graph).

| | Imported (14B, June/July) | Added today (3B) |
|---|---|---|
| Entities | 622 | 262 |
| Relations | 500 | 273 |
| Relations with evidence memories | 0 (the old API does not expose them) | 273 |

**Quality caveat.** The 3B model is noisier than the 14B that built the original graph: it types some entities
loosely (Firebase as a concept, not a technology), keeps spelling variants as separate entities ("Carmen San Diego"
and "Carmen Sandiego"), and its relations are sparser. Re-running the 235 with a larger local model
(`MEMEX_EXTRACT_MODEL`, e.g. `qwen3:14b`; slower on this CPU-only Ollama) is a one-line change if the quality matters.

**Two defects found by running it on real data, both fixed:** (1) importing the old graph marked the 231 folded
memories as already covered because they now carried the right owner; (2) the first extraction failed because the
model's reply was cut off by a 1,024-token output limit. The limit is now 2,048, very long memories are trimmed to
1,500 characters in the prompt, and a truncated reply keeps the entities that were complete.

**Mounted.** `agents/main.py` includes the memory router under `/memory` (so it cannot collide with the harness's own
`/health` and `/v1/...`), inside the same try/except pattern as the other routers. Dependencies are pinned in
`agents/memex_memory/requirements.txt`. There is deliberately no Docker layer for them: the agreed direction is a bundled
Python program the app supervises, not an image. Everything here ran natively. Mounting changes nothing for existing
callers until their base URL is pointed at `http://<harness>/memory`.

### 3h. One configuration source (2026-10-07)

Done in `runtime/` (the copy that is not live): the harness no longer carries the home network. 67 hard-coded
addresses became 0 (`tests/test_no_house_addresses.py` keeps it so), and the app now derives the harness's
environment from its own settings in one tested function (`electron/harness-env.ts`) with a contract test against
the harness sources. With nothing configured the harness talks only to its own machine; the fleet views, SSH admin
tools, remote execution and bridge list only machines that have been configured, and say "not configured" otherwise.

**Secrets found in code, removed from this copy** (rotate them if they are still live; they are also in `Memex_Core`
and its git history): the default `AGNO_DB_URL` carried a database login and password for the agno database, and the
default `TEMPLATE_DB_URL` and the template registry carried a `langfuse` login. Defaults are now empty. The SSH tools
and the auto-repair daemon also defaulted to the owner's username.

**Behavior changes to know about.** The "secondary" Ollama is now the primary when no second machine is set (every
router already treated that as single-machine mode); the gRPC gateway is off and authentication fails closed with no
identity provider; `AGNO_DB_URL` has no default, so conversation storage needs it set (replacing Postgres is the next
job). Not touched on purpose: `ops_dashboard.py` (a separate Streamlit tool, shows failures until configured),
`tools/*` `StrictHostKeyChecking=no` in the SSH tools, and Docker-network hostnames used as defaults in
`utils/gpu_queue.py` (`redis_queue`, `comfyui_gpu`, ...), which belong to the Redis and Docker removal.

**Tests.** Harness suite: 1009 passed; 1 failure that predates this work (`test_qwen38_context`, a stale mock; it fails
identically with the old network configured) and 3 files that cannot be collected here (a missing `ollama` package and
tests of the retired MemPalace service). 13 existing tests assumed the owner's network and now supply made-up machines;
one gRPC test had been passing only because an earlier test left state in a shared cache, and is now self-contained.
App suite: 707 passed.

### 3i. Postgres replaced by SQLite (2026-10-07)

The harness's stores no longer need a database server. `runtime/agents/memex_db/pg.py` speaks the part of psycopg2
the stores use, over SQLite; 24 files changed by one import line each. The agent framework's conversation storage
moved to phidata's SQLite storage. Data lives in `MEMEX_DATA_DIR` (`harness.sqlite`, `swarm.sqlite`,
`agent_sessions.sqlite`).

**How it was checked, not assumed.** 15 stores create every table they declare; 13 groups of stores round-trip real
data through their own functions; the template registry runs end to end (seeding, scoring, standard deviation,
versioning, pruning by interval); and every one of the 135 static SQL statements in the code is compiled by SQLite
against the real schema. The compile check is what found the constructs a keyword search missed: `INTERVAL '%s hours'`
with the parameter inside the quotes, `STDDEV`, `ARRAY[]::text[]` defaults, a Postgres-only `ctid` de-duplication and a
`DO $$ ... $$` block in `provider_keys.py`, and bare `CURRENT_TIMESTAMP` writing a different time format than `NOW()`.

**Found on the way**
- **Stored secrets were effectively plaintext.** With no `TOKEN_ENCRYPTION_KEY`, provider API keys and GitHub tokens were
  encrypted with a key derived from a string in the source ("dev-github-oauth-key-not-for-prod"). That fallback is
  removed: the key now comes from the environment (the app should keep one in the OS keychain and pass it, see
  `electron/harness-env.ts`) or is generated randomly once per install. A test confirms a stored key never appears in
  the database bytes. Any key stored under the old built-in key in the old Postgres is not carried over.
- **An existing bug:** the A/B-test lookup in `main.py` ordered by `ab_tests.created_at`, a column that does not exist
  (the table has `started_at`); it could never have worked. Fixed.
- A baked `ai:ai@localhost` connection default in the document-grounding path is gone, and a test now fails on any
  `scheme://user:password@host` in the harness code.

**Not done, on purpose**
- **No data copied.** Conversation history, goals, run history and saved keys in the old Postgres stay there; a new
  install starts empty. A one-off export has to be run on the machine that hosts that database.
- **The knowledge-base search** (`kb_search`, pgvector) still needs an external Postgres via `AGNO_DB_URL` and is off
  without one. Moving it onto the memory service's vector store is a separate job.
- **Redis** (GPU queue, task queue, maintenance queue) is untouched.
- The expertise and training tables (`training_runs`, `model_versions`, `ab_tests`, ...) are covered by schema and
  query checks and by the template registry test; the GPU training pipeline that writes them was not run.
- SQLite lets one writer through at a time (others wait up to 30 s). That is fine for one person's agents and the
  reason this layer would not be the answer for a multi-user server.

### 3j. Redis replaced by a local store (2026-10-07)

The harness's locks and queues no longer need a Redis server. `runtime/agents/memex_db/kv.py` implements the commands the
code uses (`SET NX EX`, `GET`, `DELETE`, `SETEX`, `RPUSH`, `BLPOP`, `LPOP`, `LREM`, `LLEN`, `LRANGE`, `INCR`, `PING`, and
the one compare-and-delete `EVAL`) on a SQLite file shared by every process on the machine. Six callers changed by
their import and their default host; an explicit `REDIS_HOST` still selects a real server.

**Checked, not assumed.** 14 tests on the commands (including expiry with a controlled clock, 16 threads racing for one
lock with exactly one winner, and a queue fed from a separate process); 8 on the real callers (the one-task queue and
its lock expiry, the GPU mutex with three contenders, the dispatcher delivering a real event, `inject_task.py` run as a
subprocess, the repair daemon's alert queue, the media job store).

**Found on the way**
- The dispatcher's "Redis is down" fallback was an in-memory queue, invisible to other processes, so events from the CLI
  injector and the repair daemon would be silently lost. There is now always a shared store.
- `gpu_queue.py` ran `pip install redis` at import time when the package was missing. Gone.
- Idle queue consumers would have taken the database write lock on every poll; a plain read now comes first.
- Two older test modules replace `utils.gpu_queue` with a `MagicMock` for the rest of the test session; anything collected
  after them silently gets truthy mock locks. The new tests load the real module themselves. Worth fixing at the source.

**Not covered.** `PUBLISH`/`SUBSCRIBE` and Lua beyond the one script (nothing uses them). A queue that spans machines
(for example the repair alerts pushed from another host) needs `REDIS_HOST` set to a real server. The multi-host GPU peer
lock (its HTTP tier) is unchanged and optional.

## 4. Fetched at run time (already bounded)

Skills fetched from GitHub are text-only, capped (60 files / 256 KB / 2 MB), pinned to a recorded
commit, path-checked, and installed behind one permission prompt per folder. Installing
tools/plugins (planned) would run repository code and must keep the approval prompt.

## 5. Not reviewed yet

- Container images: `ollama/ollama:latest`, `tecnativa/docker-socket-proxy:latest`, spire-agent
  1.10.1 (currently restart-looping), `postgres:12-alpine` (past end of life upstream),
  code-server, mongo, redis — all untagged or old in the old compose file.
- **Open Design** (`nexu-io/open-design`) — how its Dockerfile pins the clone, and its own advisories.
- **ComfyUI** and its custom nodes.
- The unfurl catalog fork (`Agent_Builder`, commit `d413cac…`) versus upstream.
- A real vulnerability scan of the harness packages (needs the pinned versions that do not exist
  yet); a full triage of the 33 npm findings; licence compatibility of everything we ship.

## Suggested order

1. Pin the harness dependencies and drop what is unused (`mempalace`, the training stack).
2. Decide MemPalace: adopt upstream vs port ours.
3. Move `phidata` → `agno` (large: 23 files) or freeze and fork phidata deliberately.
4. Electron 31 → a supported major, with electron-builder and the updater (test the installer,
   node-pty rebuild, and the browser pane).
5. Review and tag the container images, then Open Design and ComfyUI before their guided setups.
