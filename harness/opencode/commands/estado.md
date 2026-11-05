---
description: "Estado del proyecto gobernado: baseline, change requests, pendientes de aprobación y uso de modelos"
---
Muestra el estado del proyecto. Ejecuta y resume (no modifiques nada):
- `node .engineering/agd/agd.mjs status`
- `node .engineering/agd/agd.mjs verify`
- `node .engineering/agd/agd.mjs routing report --since 7d`
- `node .engineering/agd/agd.mjs docs` (resume solo nivel, si creció y qué falta)
Termina con una lista de acciones pendientes del usuario, con el comando exacto para cada una (por ejemplo `!agd change approve CR-0007`). $ARGUMENTS
Responde al usuario en español.
