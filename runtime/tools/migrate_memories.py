"""Build the new memory store from a backup of the old MemPalace service.

    python tools/migrate_memories.py --backup ~/.memex/backups/mempalace-<stamp> --owner misterobots            # dry run
    python tools/migrate_memories.py --backup ... --owner misterobots --apply [--extract]                       # write

Reads a backup taken through the old service's API (memories.json, entities.json, entity_graph.json). Does not
contact the old service and never changes the backup.

  * every other owner is folded into ``--owner`` (the old owner is kept in the record's metadata);
  * identical memories of one owner collapse to one;
  * the old knowledge graph is imported with its ids; memories it already covered are not extracted again;
  * with ``--extract``, the memories it never saw are run through the local model (OLLAMA_HOST /
    MEMEX_EXTRACT_MODEL, default llama3.2:3b).

Without ``--apply`` it only prints the plan. With it, the new store is written under ``--data`` (default
~/.memex/memory) and the tool refuses to write into a store that already has memories, so it cannot double up.
"""
import argparse
import json
import os
import pathlib
import sys
import time

HERE = pathlib.Path(__file__).resolve().parent
AGENTS = str(HERE.parent / "agents")


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--backup", required=True, help="a backup folder with memories.json (and entities.json, entity_graph.json)")
    ap.add_argument("--owner", required=True, help="the owner every memory is folded into")
    ap.add_argument("--data", default=str(pathlib.Path.home() / ".memex" / "memory"), help="where the new store lives")
    ap.add_argument("--apply", action="store_true", help="write the new store (default: print the plan only)")
    ap.add_argument("--extract", action="store_true", help="run the model over memories the old graph never covered")
    ap.add_argument("--extract-only", action="store_true", help="skip the migration; open the existing store and extract what the graph has not covered")
    ap.add_argument("--model-dir", default=None, help="embedding model folder (default ~/.memex/models/embeddinggemma-2)")
    ap.add_argument("--threads", type=int, default=8)
    args = ap.parse_args()

    backup, data = pathlib.Path(args.backup).expanduser(), pathlib.Path(args.data).expanduser()
    memories = json.loads((backup / "memories.json").read_text(encoding="utf-8"))
    sys.path.append(AGENTS)
    from memex_memory import migrate

    plan = migrate.plan(memories, consolidate_owners_into=args.owner)
    s = plan.summary()
    print(f"backup: {len(memories)} memories | plan: {s['to_store']} to store, {s['duplicates_skipped']} duplicates folded, "
          f"{s['owners_consolidated']} re-owned to '{args.owner}', {s['longer_than_embedded']} longer than the embedder reads", flush=True)
    print("wings:", ", ".join(f"{k} {v}" for k, v in list(s["wings"].items())[:10]), flush=True)
    if not args.apply:
        print("dry run: nothing written. Add --apply to build the store at", data)
        return 0

    # chromadb must load its real grpcio before the harness's own `grpc` package can shadow it
    import chromadb  # noqa: F401
    data.mkdir(parents=True, exist_ok=True)
    os.environ["MEMPALACE_PALACE_PATH"] = str(data / "palace")
    os.environ["MEMPALACE_CONFIG_DIR"] = str(data / "config")
    from memex_memory.distill import ollama_llm
    from memex_memory.embedder import GemmaEmbedder
    from memex_memory.kg import KnowledgeGraph
    from memex_memory.memories import MemoryService
    from memex_memory.service import PalaceService
    from memex_memory.store import Store

    store = Store(data / "sidecar.sqlite")
    if args.extract_only:
        kg = KnowledgeGraph(store, ollama_llm(timeout=900, num_predict=2048))
        print("re-opened store:", store.count_memories(), "memories; marked folded memories uncovered:", store.reset_folded_extraction(args.owner), flush=True)
        todo = len(store.unextracted(args.owner, 100000))
        print(f"memories the graph has not covered: {todo}", flush=True)
        t1 = time.time()
        stats = {"memories_processed": 0, "entities_created": 0, "entities_updated": 0, "relations_created": 0, "batches_failed": 0}
        while True:                       # in chunks of 50, so progress is visible and a stop loses little
            part = kg.extract(args.owner, batch_size=5, max_memories=50)
            for k in stats:
                stats[k] += part[k]
            print(f"  extracted so far: {stats}  {time.time() - t1:.0f}s", flush=True)
            if not part["memories_processed"]:
                break
        print("done. entities:", len(store.entities(args.owner, limit=100000)), "| relations:", len(store.relations(args.owner)), "| still uncovered:",
              len(store.unextracted(args.owner, 100000)), flush=True)
        store.close()
        return 0
    if store.count_memories():
        print(f"refusing to write: {data} already holds {store.count_memories()} memories", file=sys.stderr)
        return 2
    palace = PalaceService(GemmaEmbedder(model_dir=args.model_dir, threads=args.threads))
    mem = MemoryService(palace, store)
    try:
        t0 = time.time()
        res = migrate.adopt(mem, plan, progress=lambda n, t: print(f"  stored {n}/{t}  {time.time() - t0:.0f}s", flush=True))
        print(f"memories: stored {res['stored']}, failed {len(res['failed'])}  ({time.time() - t0:.0f}s)", flush=True)
        for mid, why in res["failed"][:5]:
            print("  failed:", mid, why)

        kg = KnowledgeGraph(store, ollama_llm(timeout=900, num_predict=2048) if (args.extract or args.extract_only) else None)
        if (backup / "entities.json").exists():
            ents = json.loads((backup / "entities.json").read_text(encoding="utf-8")).get(args.owner) or []
            graph = json.loads((backup / "entity_graph.json").read_text(encoding="utf-8")).get(args.owner) or {}
            edges = (graph.get("graph") or {}).get("edges") or []
            through = max((e.get("created_at") or "" for e in ents), default="") or None
            print("old graph:", kg.import_graph(args.owner, ents, edges, already_extracted_through=through), flush=True)
        todo = len(store.unextracted(args.owner, 100000))
        print(f"memories the graph has not covered: {todo}", flush=True)
        if args.extract and todo:
            t1 = time.time()
            print("extraction:", kg.extract(args.owner, batch_size=5, max_memories=todo), f"({time.time() - t1:.0f}s)", flush=True)
        print("done. store:", data, "| memories:", store.count_memories(), "| entities:", len(store.entities(args.owner, limit=100000)),
              "| relations:", len(store.relations(args.owner)), flush=True)
    finally:
        palace.close()
        store.close()
    return 0


if __name__ == "__main__":
    sys.exit(main())
