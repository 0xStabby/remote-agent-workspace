terraform {
  required_version = "= 1.15.6"
  required_providers {
    hcloud = {
      source  = "hetznercloud/hcloud"
      version = "= 1.72.0"
    }
  }
}
variable "token" {
  type      = string
  sensitive = true
  ephemeral = true
}
variable "guest" {
  type = object({
    name = string, request = string, region = string, plan = string, image = string, source = string, cloud_init = string, key_id = number
  })
}
provider "hcloud" {
  token = var.token
}
resource "hcloud_firewall" "guest" {
  lifecycle { prevent_destroy = true }
  name = "raw-${var.guest.request}"
  rule {
    direction  = "in"
    protocol   = "tcp"
    port       = "22"
    source_ips = ["${var.guest.source}/32"]
  }
}
resource "hcloud_server" "guest" {
  lifecycle { prevent_destroy = true }
  name         = var.guest.name
  server_type  = var.guest.plan
  image        = var.guest.image
  location     = var.guest.region
  ssh_keys     = [tostring(var.guest.key_id)]
  firewall_ids = [hcloud_firewall.guest.id]
  labels       = { raw = var.guest.request }
  backups      = false
  public_net {
    ipv4_enabled = true
    ipv6_enabled = false
  }
  user_data = var.guest.cloud_init
}
output "resource_id" { value = tostring(hcloud_server.guest.id) }
output "addresses" {
  value     = [[hcloud_server.guest.ipv4_address]]
  sensitive = true
}
