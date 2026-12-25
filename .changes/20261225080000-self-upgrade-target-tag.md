---
bump: patch
section: Fixed
---
- Updating Admin itself from Admin → Services installs the version you chose. Before, it restarted on the version set in `docker-compose.yml`. Version 1.4.6 and older cannot update themselves this way: run `git pull && docker compose pull && docker compose up -d` once in the docker-sh directory, and the button works from then on.
