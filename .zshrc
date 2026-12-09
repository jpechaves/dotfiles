typeset -U path
export PATH=$HOME/bin:$HOME/.local/bin:$PATH
export ZSH="$HOME/.oh-my-zsh"

ZSH_THEME="robbyrussell"
CASE_SENSITIVE="true"
ENABLE_CORRECTION="true"
HIST_STAMPS="dd/mm/yyyy"

plugins=(rails ruby git)

# antidote first, so zsh-completions is on fpath before OMZ runs compinit
source $HOMEBREW_PREFIX/opt/antidote/share/antidote/antidote.zsh
antidote load

source $ZSH/oh-my-zsh.sh   # runs compinit once

eval "$(mise activate zsh)"

if [[ -n $SSH_CONNECTION ]]; then
  export EDITOR="vim"
else
  export EDITOR="cot -w"
fi

alias zshconfig="cot ~/.zshrc"
alias ohmyzsh="cot ~/.oh-my-zsh"
alias reload="exec zsh"
# alias dsa='docker stop $(docker ps -a -q)'