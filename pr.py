import json
body='''<!-- claude-projects-attribution: {"github_login":"pablo-fernandezd"} -->
_Requested by **Pablo** · [project thread](https://claude.ai/code/project/chan_01PT82QdpiKDDfdDuMEh4iFt?thread=cmsg_01PT82QdpiKDDfdDuMEh4iFt5gF5UuNFG3wKVgfp5pgVwD)_

A test between two scratch branches, not a change to Sprintloop. It is closed as soon as GitHub has answered.

`docs/limitations.md` says that nobody has checked whether all the settings of GitHub's own merge are git's defaults. Here the base branch renamed a folder and the head branch added a file to the folder under its old name. Git's default calls that a conflict. Does GitHub?

🤖 Generated with [Claude Code](https://claude.com/claude-code)

https://claude.ai/code/session_01XiPpzR7p6MmGr6rjfnxTwH
'''
print(json.dumps({'title':'Scratch, do not merge: how GitHub merges a file added to a renamed folder','head':'scratch/merge-settings-head','base':'scratch/merge-settings-base','body':body,'draft':True}))
