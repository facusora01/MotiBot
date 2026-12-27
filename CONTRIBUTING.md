# Contribuir a MotiBot

Gracias por querer ayudar. Cualquiera puede proponer cambios; el mantenedor
revisa cada PR y decide si entra, si necesita cambios o si se cierra.

## Cómo proponer un cambio

1. Hacé un fork del repo y cloná tu fork.
2. Creá una rama desde `main` con un nombre que diga qué hace:
   `feat/...` (algo nuevo), `fix/...` (un bug) o `chore/...` (mantenimiento).
3. Hacé el cambio y corré los tests:
   ```bash
   npm install
   npm test
   ```
4. Pusheá la rama a tu fork y abrí un PR contra `main`. Completá la plantilla.

`main` está protegida: nadie pushea directo, todo entra por PR. Cada merge a
`main` se deploya solo al servidor, por eso se revisa todo antes de mergear.

Para cambios grandes (comandos nuevos, cambios en la base de datos, nuevas
dependencias), abrí primero un issue para charlarlo y no trabajar de más.

## Probar en local

Seguí el [Setup del README](README.md#setup). Para probar con un WhatsApp real
sin tocar producción, usá `./scripts/start.ps1` (Docker); ver
[Probar en local con Docker](README.md#probar-en-local-con-docker-antes-de-deployar).
Usá un número de prueba, no tu WhatsApp personal.

## Qué se tiene en cuenta al revisar

- Un PR, un cambio. Más chico se revisa más rápido.
- Los tests pasan y, si el cambio agrega lógica, suma un caso en `tests.js`.
- Sin dependencias nuevas salvo que hagan falta de verdad.
- Las fotos, videos y audios de los usuarios se usan y se descartan: nunca se
  guardan en disco ni en la base.
- Nada de secretos en el código: claves y tokens van en `.env`
  (documentados en `env.example`).
- Los cambios en `.github/workflows/` o en el deploy se revisan con lupa y
  pueden no aceptarse.

## Reportar un bug o pedir algo

Abrí un issue con qué pasó, qué esperabas y cómo reproducirlo. Si es un
problema de seguridad, no lo publiques en un issue: avisá por privado al
mantenedor desde su perfil de GitHub.
