# FormDesk Performance Baseline - 2026-05-01

This baseline was captured from the current online FormDesk deployment before Phase 0 request timing instrumentation.
The public Trada endpoint later moved to HTTPS on 2026-05-08; the URLs below use the current HTTPS origin, while the timing values remain the original 2026-05-01 baseline.

Command shape:

```bash
curl -sS -o /tmp/trada-perf-body -w 'status=%{http_code} ttfb=%{time_starttransfer}s total=%{time_total}s size=%{size_download}\n' "$url"
```

No cookies, credentials, request bodies, response bodies, or secret values are included below.

| URL | Status | TTFB | Total | Size |
| --- | ---: | ---: | ---: | ---: |
| `https://111.231.23.215/formdesk/` | 200 | 0.041112s | 0.041304s | 650 |
| `https://111.231.23.215/formdesk/assets/index-Cj9uZEdM.js` | 200 | 0.023340s | 0.068004s | 324447 |
| `https://111.231.23.215/formdesk/assets/index-DvIeWHiK.css` | 200 | 0.024875s | 0.025126s | 47629 |
| `https://111.231.23.215/formdesk/api/bootstrap` | 401 | 0.020172s | 0.020281s | 26 |

Notes:

- `/formdesk/api/bootstrap` returned `401` as expected for an unauthenticated request.
- Sizes are `curl` `size_download` byte counts.
