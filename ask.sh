# push both branches, wait until GitHub has merged this pair, and compare its tree with local merges
export GIT_CONFIG_NOSYSTEM=1 GIT_CONFIG_GLOBAL=/dev/null
W=/var/tmp/orch-ghmerge R=/home/user/sprintloop
cd $R; git fetch -q $W +base:refs/scratch/base +head:refs/scratch/head
git push -q origin refs/scratch/base:refs/heads/scratch/merge-settings-base refs/scratch/head:refs/heads/scratch/merge-settings-head 2>&1 | grep -v "^remote" 
H=$(git rev-parse refs/scratch/head) B=$(git rev-parse refs/scratch/base)
for i in $(seq 1 15); do sleep 4; S=$(gh api repos/pablo-fernandezd/sprintloop/pulls/327 --jq '[.head.sha,.base.sha,(.mergeable|tostring),.mergeable_state]|join(" ")'); set -- $S; [ "$1" = "$H" ] && [ "$3" != null ] && break; done
echo "GitHub: $S (base wanted ${B})"
git fetch -q origin +refs/pull/327/merge:refs/scratch/merge
P=$(git log -1 --format=%P refs/scratch/merge); echo "merge ref parents: $P"
echo "GitHub's tree: $(git rev-parse 'refs/scratch/merge^{tree}')"
echo "git default:   $(git merge-tree --write-tree --no-messages $B $H | head -1) exit $(git merge-tree --write-tree --no-messages $B $H >/dev/null; echo $?)"
echo "no dir rename: $(git -c merge.directoryRenames=false merge-tree --write-tree --no-messages $B $H | head -1) exit $(git -c merge.directoryRenames=false merge-tree --write-tree --no-messages $B $H > /dev/null; echo $?)"
