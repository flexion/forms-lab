{ config, pkgs, ... }:

{
  users.users.root.openssh.authorizedKeys.keys = [
    "ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIFzeSniNbg+JvwI93ehqMNWdF1d4WWHDeY8rFHmufek0 daniel@pve"
    "ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIOD2V8Db+8Z3gaND+8WL68ynAG8noIeiQvhAOKXAo4BK dnaab@flexion.us"
  ];
}
