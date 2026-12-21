#!/bin/bash
# Launch template user data for a runner pool on EC2 Auto Scaling: each instance
# starts one runner, named for its instance id so the scaler can protect the
# instances whose runners hold a lease from scale-in.
#
# Setup, in order:
#   1. In the portal (Runners > Runner pools), make the pool with autoscale
#      bounds, then an Enroll token from Add runners. Store the token in Secrets
#      Manager as kirocrew/runner-pool-enroll.
#   2. Make a launch template on an Amazon Linux 2023 AMI with this file as its
#      user data, and an instance profile that may read that secret
#      (secretsmanager:GetSecretValue on it). Put your server address below.
#   3. Make an Auto Scaling group from the template with min and max matching
#      the pool's bounds and desired capacity 0.
#   4. Make a Scale token, then run the scaler anywhere with AWS credentials
#      carrying scaler-policy.json (the ECS scaler image fits):
#        kirocrew private-crews scaler --server URL --pool POOL_ID \
#            --asg AUTO_SCALING_GROUP
#      with the token in KIROCREW_PRIVATE_CREWS_SCALE_TOKEN. It sets the group's
#      desired capacity from the pool's demand every 30 seconds.
#
# The runner image runs leases in containers with Docker in Docker, so it needs
# --privileged; with Sysbox installed on the AMI, use --runtime sysbox-runc
# instead and drop --privileged.
set -euo pipefail

SERVER=https://crews.example.com
SECRET_ID=kirocrew/runner-pool-enroll
RUNNER_IMAGE=ghcr.io/kirodotdev/kirocrew-runner:stable

dnf install -y docker
systemctl enable --now docker

TOKEN_URL=http://169.254.169.254/latest/api/token
IMDS_TOKEN=$(curl -sS -X PUT "$TOKEN_URL" -H 'X-aws-ec2-metadata-token-ttl-seconds: 300')
INSTANCE_ID=$(curl -sS -H "X-aws-ec2-metadata-token: $IMDS_TOKEN" \
  http://169.254.169.254/latest/meta-data/instance-id)
REGION=$(curl -sS -H "X-aws-ec2-metadata-token: $IMDS_TOKEN" \
  http://169.254.169.254/latest/meta-data/placement/region)
ENROLL_TOKEN=$(aws secretsmanager get-secret-value --region "$REGION" \
  --secret-id "$SECRET_ID" --query SecretString --output text)

# The token goes in through the environment, never the command line, so it is
# not in the instance's process list.
docker run -d --name kirocrew-runner --restart unless-stopped --privileged \
  -e KIROCREW_PRIVATE_CREWS_ENROLLMENT_TOKEN="$ENROLL_TOKEN" \
  -v kirocrew-runner:/home/kirocrew \
  "$RUNNER_IMAGE" \
  --server "$SERVER" --name "$INSTANCE_ID" --lease-image "$RUNNER_IMAGE"
