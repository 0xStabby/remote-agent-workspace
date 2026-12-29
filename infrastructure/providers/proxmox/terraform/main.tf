terraform {
  required_version = "= 1.15.6"
  required_providers {
    proxmox = {
      source  = "bpg/proxmox"
      version = "= 0.111.1"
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
    endpoint = string, node = string, name = string, vmid = number,
    storage  = string, snippets = string, image = string, cloud_init = string,
    cores    = number, cpu = string, memory = number, minimum = number,
    disk     = number, extra_disks = list(number), on_boot = bool,
    bridge   = string, vlan = number, address = string, gateway = string,
    dns      = list(string), tags = list(string)
  })
}
provider "proxmox" {
  endpoint  = var.guest.endpoint
  api_token = var.token
}
resource "proxmox_virtual_environment_file" "init" {
  lifecycle { prevent_destroy = true }
  content_type = "snippets"
  datastore_id = var.guest.snippets
  node_name    = var.guest.node
  overwrite    = false
  upload_mode  = "stream"
  source_raw {
    file_name = "raw-${var.guest.name}-${var.guest.vmid}.yaml"
    data      = var.guest.cloud_init
  }
}
resource "proxmox_virtual_environment_vm" "guest" {
  lifecycle { prevent_destroy = true }
  name          = var.guest.name
  node_name     = var.guest.node
  vm_id         = var.guest.vmid
  tags          = var.guest.tags
  started       = true
  on_boot       = var.guest.on_boot
  machine       = "q35"
  bios          = "ovmf"
  scsi_hardware = "virtio-scsi-single"
  boot_order    = ["scsi0"]
  cpu {
    cores = var.guest.cores
    type  = var.guest.cpu
  }
  memory {
    dedicated = var.guest.memory * 1024
    floating  = var.guest.minimum * 1024
  }
  agent { enabled = true }
  efi_disk {
    datastore_id      = var.guest.storage
    type              = "4m"
    pre_enrolled_keys = false
  }
  disk {
    datastore_id = var.guest.storage
    file_id      = var.guest.image
    interface    = "scsi0"
    iothread     = true
    discard      = "on"
    size         = var.guest.disk
  }
  dynamic "disk" {
    for_each = var.guest.extra_disks
    content {
      datastore_id = var.guest.storage
      interface    = "scsi${disk.key + 1}"
      size         = disk.value
    }
  }
  serial_device { device = "socket" }
  initialization {
    datastore_id      = var.guest.storage
    user_data_file_id = proxmox_virtual_environment_file.init.id
    dns { servers = var.guest.dns }
    ip_config {
      ipv4 {
        address = var.guest.address
        gateway = var.guest.gateway
      }
    }
  }
  network_device {
    bridge  = var.guest.bridge
    model   = "virtio"
    vlan_id = var.guest.vlan
  }
}
output "resource_id" { value = proxmox_virtual_environment_vm.guest.id }
output "addresses" {
  value     = proxmox_virtual_environment_vm.guest.ipv4_addresses
  sensitive = true
}
