# shellcheck shell=bash
# meguri_record <種類> <フィールド>...: 1 件を NUL 区切りで出す。種類とフィールドの並びは src/record.rs の表に合わせる
meguri_record() {
  printf '%s\0' "$@"
}
