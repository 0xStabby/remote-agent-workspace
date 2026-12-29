terraform {
  required_version = "= 1.15.6"
  required_providers {
    digitalocean = {
      source  = "digitalocean/digitalocean"
      version = "= 2.115.0"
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
provider "digitalocean" {
  token          = var.token
  http_retry_max = 0
}
resource "digitalocean_tag" "guest" {
  lifecycle { prevent_destroy = true }
  name = "raw-${var.guest.request}"
}
resource "digitalocean_firewall" "guest" {
  lifecycle { prevent_destroy = true }
  name = "raw-${var.guest.request}"
  tags = [digitalocean_tag.guest.name]
  inbound_rule {
    protocol         = "tcp"
    port_range       = "22"
    source_addresses = ["${var.guest.source}/32"]
  }
  outbound_rule {
    protocol              = "tcp"
    port_range            = "1-65535"
    destination_addresses = ["0.0.0.0/0"]
  }
  outbound_rule {
    protocol              = "udp"
    port_range            = "1-65535"
    destination_addresses = ["0.0.0.0/0"]
  }
  outbound_rule {
    protocol              = "icmp"
    destination_addresses = ["0.0.0.0/0"]
  }
}
resource "digitalocean_droplet" "guest" {
  lifecycle { prevent_destroy = true }
  depends_on = [digitalocean_firewall.guest]
  name       = var.guest.name
  region     = var.guest.region
  size       = var.guest.plan
  image      = var.guest.image
  ssh_keys   = [tostring(var.guest.key_id)]
  tags       = [digitalocean_tag.guest.name]
  ipv6       = false
  backups    = false
  user_data  = var.guest.cloud_init
}
output "resource_id" { value = tostring(digitalocean_droplet.guest.id) }
output "addresses" {
  value     = [[digitalocean_droplet.guest.ipv4_address]]
  sensitive = true
}
