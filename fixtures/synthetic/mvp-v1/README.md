# MVP v1 synthetic demo logs

Synthetic, invented logs for the three demo scenarios. They contain no real serial numbers, hostnames, addresses or
company data. Slot labels (`DIMM_A1`) and device names (`nvme0n1`) are examples of contextual labels, not identities.

| Scenario                | Files                           | How to use                                                     |
| ----------------------- | ------------------------------- | -------------------------------------------------------------- |
| 1. DIMM failure         | `scenario-1-dimm/*.txt`         | Upload the three files together, or zip them (`pnpm mvp:demo`) |
| 2. NVMe failure         | `scenario-2-nvme/*.txt`         | Zip them (`pnpm mvp:demo` builds `out/scenario-2-nvme.zip`)    |
| 3. Raw text, no SN / PN | `scenario-3-raw-text/paste.txt` | Paste the file's text into the import page                     |
