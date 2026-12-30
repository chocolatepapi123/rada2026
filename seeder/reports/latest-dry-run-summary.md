## RADAA Automated Accommodation Discovery Summary

- **Mode:** `dry-run` (`dry_run=True`)
- **Region filter:** `all`
- **Reconciled:** `YES` (290 / 290, delta=0)
- **Production writes:** Supabase=`0`, R2=`0`, Timbuktu allowed=`False`

### Mutually Exclusive Outcomes
| Outcome | Count |
| --- | ---: |
| `verified` | 28 |
| `incomplete` | 182 |
| `uncertain` | 5 |
| `rejected` | 69 |
| `duplicate_in_batch` | 6 |
| `duplicate_existing` | 0 |
| `verified_protected` | 0 |
| `outside_requested_region` | 0 |
| `skipped_checkpoint_seen` | 0 |
| `unprocessed_cap` | 0 |
| `invalid_input` | 0 |

### By Region
| Region | Verified | Incomplete | Uncertain | Rejected | With Image | With Website |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| `kajiado` | 0 | 14 | 2 | 0 | 0 | 0 |
| `kiambu` | 1 | 12 | 0 | 0 | 0 | 1 |
| `machakos` | 4 | 39 | 2 | 0 | 0 | 2 |
| `nairobi_north_east` | 6 | 36 | 0 | 0 | 1 | 5 |
| `nairobi_west` | 17 | 81 | 1 | 0 | 6 | 16 |
| `outside_supported` | 0 | 0 | 0 | 16 | 0 | 0 |
| `unresolved` | 0 | 0 | 0 | 53 | 0 | 0 |

### By Category
| Category | Verified | Incomplete | Uncertain | With Image | With Website |
| --- | ---: | ---: | ---: | ---: | ---: |
| Getaways & Resorts | 1 | 17 | 0 | 0 | 0 |
| Hotels & Stays | 27 | 165 | 5 | 7 | 24 |

### Images & Resilience
- Discovered: **7**, Accepted (licensed & verified): **7**, Rejected license: **0**, Rejected relevance: **0**, Rejected quality: **0**, Duplicates: **0**
- HTTP requests: **32**, retries: **0**, 429s: **0**, 5xx: **0**, timeouts: **0**
- Source errors: **0**, fatal errors: **0**

### Timbuktu Travel Image Source Status
- Permission granted: **`False`** (matched refs: **0**, awaiting permission: **0**, authorized: **0**, duplicates: **0**, rejected matches: **0**)
