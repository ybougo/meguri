# shellcheck shell=bash
# 会話ごとに、CLI が残した記録からトークン数のところだけを出す（合計は読む側で行う）。引数は CLI と会話の ID の繰り返し。
# 会話の文の中にある同じ形の文字は、引用符が \" になっているので当たらない
set -u
shopt -s nullglob globstar
while [ $# -ge 2 ]; do
  cli=$1
  id=$2
  shift 2
  files=()
  case $cli in
    claude)
      projects=${CLAUDE_CONFIG_DIR:-$HOME/.claude}/projects
      # サブエージェントの分は別のファイルにある
      files=("$projects"/*/"$id".jsonl "$projects"/*/"$id"/subagents/**/*.jsonl)
      ;;
    codex) files=("${CODEX_HOME:-$HOME/.codex}"/sessions/*/*/*/rollout-*-"$id".jsonl) ;;
    copilot)
      file=${COPILOT_HOME:-$HOME/.copilot}/session-state/$id/events.jsonl
      if [ -f "$file" ]; then files=("$file"); fi
      ;;
  esac
  [ ${#files[@]} -gt 0 ] || continue
  case $cli in
    claude)
      counts=$(grep -h '"type":"assistant"' -- "${files[@]}" |
        grep -oE '"id":"msg_[^"]+"|"(input|cache_creation_input|cache_read_input|output)_tokens":[0-9]+')
      ;;
    # それまでの合計が毎回残る
    codex) counts=$(grep -ho '"total_token_usage":{[^}]*}' -- "${files[@]}" | tail -n 1 | grep -oE '"[a-z_]+":[0-9]+') ;;
    copilot)
      counts=$(grep -h '^{"type":"session.usage_record"' -- "${files[@]}" |
        grep -oE '"(inputTokens|cacheReadTokens|outputTokens)":[0-9]+')
      ;;
  esac
  # 1 つもなければ、0 ではなく分からないものとして扱う
  [ -n "$counts" ] || continue
  meguri_record USAGE "$cli" "$id" "$counts"
done
