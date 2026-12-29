mock_provider "proxmox" {
  mock_resource "proxmox_virtual_environment_file" {
    defaults = { id = "files:snippets/raw-example-1234.yaml" }
  }
  mock_resource "proxmox_virtual_environment_vm" {
    defaults = { id = "1234" }
  }
}
run "custom_guest" {
  command = plan
  variables {
    token = "unused"
    guest = {
      endpoint = "https://cluster.example.org", node = "lab", name = "example", vmid = 1234
      storage  = "disks", snippets = "files", image = "files:iso/guest.img", cloud_init = "#cloud-config\n"
      cores    = 6, cpu = "host", memory = 12, minimum = 4
      disk     = 60, extra_disks = [80], on_boot = false
      bridge   = "vmbr2", vlan = 200, address = "192.0.2.10/24", gateway = "192.0.2.1"
      dns      = ["192.0.2.1"], tags = ["raw"]
    }
  }
  assert {
    condition     = proxmox_virtual_environment_vm.guest.memory[0].dedicated == 12288 && length(proxmox_virtual_environment_vm.guest.disk) == 2 && proxmox_virtual_environment_vm.guest.network_device[0].vlan_id == 200
    error_message = "Custom resources must match the request."
  }
}
run "initial_allocation" {
  command = apply
  variables {
    token = "unused"
    guest = {
      endpoint = "https://cluster.example.org", node = "lab", name = "example", vmid = 1234
      storage  = "disks", snippets = "files", image = "files:iso/guest.img", cloud_init = "#cloud-config\n"
      cores    = 6, cpu = "host", memory = 12, minimum = 4
      disk     = 60, extra_disks = [80], on_boot = false
      bridge   = "vmbr2", vlan = 200, address = "192.0.2.10/24", gateway = "192.0.2.1"
      dns      = ["192.0.2.1"], tags = ["raw"]
    }
  }
  assert {
    condition     = proxmox_virtual_environment_vm.guest.memory[0].dedicated == 12288 && length(proxmox_virtual_environment_vm.guest.disk) == 2 && proxmox_virtual_environment_vm.guest.network_device[0].vlan_id == 200
    error_message = "Custom resources must match the request."
  }
}
run "resized" {
  command = plan
  variables {
    token = "unused"
    guest = {
      endpoint = "https://cluster.example.org", node = "lab", name = "example", vmid = 1234
      storage  = "disks", snippets = "files", image = "files:iso/guest.img", cloud_init = "#cloud-config\n"
      cores    = 8, cpu = "host", memory = 16, minimum = 4
      disk     = 60, extra_disks = [80], on_boot = false
      bridge   = "vmbr2", vlan = 200, address = "192.0.2.10/24", gateway = "192.0.2.1"
      dns      = ["192.0.2.1"], tags = ["raw"]
    }
  }
}
