"""Локальна модель. Вхід і вихід — окремі JSON-рядки через анонімні канали."""
import json
import sys
from functools import lru_cache
import torch
from sentence_transformers import SentenceTransformer

torch.set_num_threads(2)
model = SentenceTransformer("sentence-transformers/paraphrase-multilingual-MiniLM-L12-v2",
                            local_files_only=True, device="cpu")
@lru_cache(maxsize=256)
def query(text):
    return model.encode([text], normalize_embeddings=True)

for line in sys.stdin:
    try:
        request = json.loads(line)
        texts = request["texts"]
        vectors = query(texts[0]) if len(texts) == 1 else model.encode(texts, normalize_embeddings=True)
        print(json.dumps({"id": request["id"], "vectors": vectors.tolist()}), flush=True)
    except Exception:
        print("{}", flush=True)
