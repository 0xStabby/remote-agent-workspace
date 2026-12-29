terraform {
  required_version = "= 1.15.6"
  required_providers {
    vultr = {
      source  = "vultr/vultr"
      version = "= 2.31.2"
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
    name    = string, region = string, plan = string, os = number,
    source  = string, prefix = number, cloud_init = string
    backups = bool, ddos_protection = bool
  })
}
provider "vultr" {
  api_key     = var.token
  retry_limit = 0
}
resource "vultr_firewall_group" "guest" {
  lifecycle { prevent_destroy = true }
  description = "RAW SSH - ${var.guest.name}"
}
resource "vultr_firewall_rule" "ssh" {
  lifecycle { prevent_destroy = true }
  firewall_group_id = vultr_firewall_group.guest.id
  protocol          = "tcp"
  ip_type           = "v4"
  subnet            = var.guest.source
  subnet_size       = var.guest.prefix
  port              = "22"
}
resource "vultr_instance" "guest" {
  lifecycle { prevent_destroy = true }
  depends_on        = [vultr_firewall_rule.ssh]
  region            = var.guest.region
  plan              = var.guest.plan
  os_id             = var.guest.os
  label             = var.guest.name
  hostname          = var.guest.name
  tags              = ["raw", "terraform"]
  activation_email  = false
  enable_ipv6       = false
  backups           = var.guest.backups ? "enabled" : "disabled"
  ddos_protection   = var.guest.ddos_protection
  firewall_group_id = vultr_firewall_group.guest.id
  user_data         = var.guest.cloud_init
}
output "resource_id" { value = vultr_instance.guest.id }
output "addresses" {
  value     = [[vultr_instance.guest.main_ip]]
  sensitive = true
}
