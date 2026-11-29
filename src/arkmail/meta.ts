/**
 * Metadane pluginu ArkMail - pojedyncze zrodlo prawdy o wersji.
 * PLUGIN_VERSION musi byc rowne plugin.json metadata.version i nazwie
 * zipa w releases/ (straznik: tests/version.test.mjs, guard w build.js).
 * PLUGIN_BUILD_DATE nadpisuje scripts/stamp_build_date.py przy release.
 */

export const PLUGIN_VERSION = "1.30.25-debug.2";
export const PLUGIN_BUILD_DATE = "29-11-2026";

export const PLUGIN_NAME = "ArkMail";
export const PLUGIN_AUTHOR = "Isithunzi000";
export const PLUGIN_DESCRIPTION =
  "ArkMail to kompleksowy system pocztowy: skrzynki, kontakty, archiwum i pisanie listow (alias /arkmail).";
