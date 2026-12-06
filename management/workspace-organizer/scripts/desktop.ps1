param(
    [ValidateSet('inspect', 'apply', 'undo')]
    [string]$Action = 'inspect',
    [string]$Batch
)

$ErrorActionPreference = 'Stop'
if (-not ('WorkspaceDesktop.Layout' -as [type])) {
    Add-Type -TypeDefinition @'
using System;
using System.Collections.Generic;
using System.Runtime.InteropServices;

namespace WorkspaceDesktop {
    [StructLayout(LayoutKind.Sequential)]
    public struct Point {
        public int X;
        public int Y;
    }

    [ComImport, Guid("6d5140c1-7436-11ce-8034-00aa006009fa"),
     InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    interface ServiceProvider {
        [PreserveSig] int QueryService(ref Guid service, ref Guid iid,
            [MarshalAs(UnmanagedType.Interface)] out object result);
    }

    [ComImport, Guid("000214e2-0000-0000-c000-000000000046"),
     InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    interface ShellBrowser {
        // 前置方法仅占用 COM 虚表位置。
        void GetWindow(); void ContextSensitiveHelp(); void InsertMenus();
        void SetMenu(); void RemoveMenus(); void SetStatusText();
        void EnableModeless(); void TranslateAccelerator(); void BrowseObject();
        void GetViewStateStream(); void GetControlWindow(); void SendControlMsg();
        [PreserveSig] int QueryActiveShellView(
            [MarshalAs(UnmanagedType.Interface)] out object result);
    }

    [ComImport, Guid("cde725b0-ccc9-4519-917e-325d72fab4ce"),
     InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    interface FolderView {
        void GetCurrentViewMode(); void SetCurrentViewMode(); void GetFolder();
        [PreserveSig] int Item(int index, out IntPtr item);
        [PreserveSig] int ItemCount(int flags, out int count);
        void Items(); void GetSelectionMarkedItem(); void GetFocusedItem();
        [PreserveSig] int GetItemPosition(IntPtr item, out Point position);
        void GetSpacing(); void GetDefaultSpacing();
        [PreserveSig] int GetAutoArrange();
        void SelectItem();
        [PreserveSig] int SelectAndPositionItems(uint count,
            [MarshalAs(UnmanagedType.LPArray)] IntPtr[] items,
            [MarshalAs(UnmanagedType.LPArray)] Point[] positions, uint flags);
    }

    public class Icon {
        public string Id { get; set; }
        public string Name { get; set; }
        public int X { get; set; }
        public int Y { get; set; }
    }

    public class Layout {
        [DllImport("shell32.dll")] static extern int ILGetSize(IntPtr item);
        [DllImport("shell32.dll")] static extern IntPtr ILCombine(IntPtr root, IntPtr item);
        [DllImport("shell32.dll")] static extern int SHGetSpecialFolderLocation(
            IntPtr hwnd, int folder, out IntPtr item);
        [DllImport("shell32.dll")] static extern int SHGetNameFromIDList(
            IntPtr item, uint flags, out IntPtr name);
        [DllImport("user32.dll")] static extern int GetSystemMetrics(int index);

        readonly FolderView view;
        public Layout(object desktop) {
            var service = new Guid("4c96be40-915c-11cf-99d3-00aa004ae837");
            var iid = typeof(ShellBrowser).GUID;
            object browser, result;
            Marshal.ThrowExceptionForHR(((ServiceProvider)desktop)
                .QueryService(ref service, ref iid, out browser));
            Marshal.ThrowExceptionForHR(((ShellBrowser)browser).QueryActiveShellView(out result));
            view = (FolderView)result;
        }

        public bool AutoArrange() {
            int result = view.GetAutoArrange();
            Marshal.ThrowExceptionForHR(result);
            return result == 0;
        }

        public int Width() { return GetSystemMetrics(78); }
        public int Height() { return GetSystemMetrics(79); }
        public string Bounds() {
            return String.Join(",", GetSystemMetrics(76), GetSystemMetrics(77), Width(), Height());
        }

        static string DisplayName(IntPtr root, IntPtr child) {
            IntPtr full = ILCombine(root, child);
            if (full == IntPtr.Zero) return String.Empty;
            try {
                IntPtr name;
                if (SHGetNameFromIDList(full, 0, out name) < 0) return String.Empty;
                try { return Marshal.PtrToStringUni(name); }
                finally { Marshal.FreeCoTaskMem(name); }
            } finally { Marshal.FreeCoTaskMem(full); }
        }

        public Icon[] Read() {
            int count;
            IntPtr root;
            Marshal.ThrowExceptionForHR(view.ItemCount(2, out count));
            Marshal.ThrowExceptionForHR(SHGetSpecialFolderLocation(IntPtr.Zero, 0, out root));
            var icons = new List<Icon>();
            try {
                for (int index = 0; index < count; index++) {
                    IntPtr item;
                    Marshal.ThrowExceptionForHR(view.Item(index, out item));
                    try {
                        var bytes = new byte[ILGetSize(item)];
                        Marshal.Copy(item, bytes, 0, bytes.Length);
                        Point position;
                        Marshal.ThrowExceptionForHR(view.GetItemPosition(item, out position));
                        icons.Add(new Icon { Id = Convert.ToBase64String(bytes),
                            Name = DisplayName(root, item), X = position.X, Y = position.Y });
                    } finally { Marshal.FreeCoTaskMem(item); }
                }
            } finally { Marshal.FreeCoTaskMem(root); }
            return icons.ToArray();
        }

        public void Set(Icon[] icons) {
            var items = new IntPtr[icons.Length];
            var positions = new Point[icons.Length];
            try {
                for (int i = 0; i < icons.Length; i++) {
                    var bytes = Convert.FromBase64String(icons[i].Id);
                    items[i] = Marshal.AllocCoTaskMem(bytes.Length);
                    Marshal.Copy(bytes, 0, items[i], bytes.Length);
                    positions[i] = new Point { X = icons[i].X, Y = icons[i].Y };
                }
                Marshal.ThrowExceptionForHR(view.SelectAndPositionItems(
                    (uint)items.Length, items, positions, 0x80));
            } finally {
                foreach (IntPtr item in items) Marshal.FreeCoTaskMem(item);
            }
        }
    }
}
'@
}

$shell = New-Object -ComObject Shell.Application
$where = 0
$root = $null
$hwnd = 0
$desktop = $shell.Windows().FindWindowSW([ref]$where, [ref]$root, 8, [ref]$hwnd, 1)
if ($null -eq $desktop) { throw '当前用户没有可读取的 Windows 桌面会话' }
$layout = [WorkspaceDesktop.Layout]::new($desktop)
$original = @($layout.Read())
$bounds = $layout.Bounds()
if ($Action -eq 'inspect') {
    @{ bounds = $bounds; autoArrange = $layout.AutoArrange(); icons = $original } |
        ConvertTo-Json -Depth 5
    return
}

if (!$Batch) { throw '需要包含预览和目标坐标的批次文件' }
if ($layout.AutoArrange()) { throw '当前桌面启用了自动排列，无法应用指定位置' }
$record = Get-Content -LiteralPath $Batch -Raw -Encoding UTF8 | ConvertFrom-Json
if ($record.bounds -ne $bounds) { throw '当前显示范围与批次记录不同' }
$current = [Collections.Generic.Dictionary[string, object]]::new([StringComparer]::Ordinal)
foreach ($icon in $original) { $current.Add($icon.Id, $icon) }
$changes = [Collections.Generic.List[WorkspaceDesktop.Icon]]::new()
$ids = [Collections.Generic.HashSet[string]]::new([StringComparer]::Ordinal)
if ($Action -eq 'undo') {
    $expected = $record.actual
    $target = $record.before
} else {
    if ($null -ne $record.actual) { throw '该批次已有执行记录' }
    $expected = $record.before
    $target = $record.target
}
if ($null -eq $expected -or $null -eq $target -or $target.Count -eq 0 -or $expected.Count -ne $target.Count) {
    throw '批次缺少完整的坐标记录'
}
$previous = [Collections.Generic.Dictionary[string, object]]::new([StringComparer]::Ordinal)
foreach ($item in $expected) { $previous.Add($item.id, $item) }
foreach ($item in $target) {
    if (!$current.ContainsKey($item.id) -or !$previous.ContainsKey($item.id) -or !$ids.Add($item.id)) {
        throw '批次图标缺失或重复'
    }
    $live = $current[$item.id]
    $before = $previous[$item.id]
    if ($live.X -ne $before.x -or $live.Y -ne $before.y) { throw '图标位置已变化，请重新预览' }
    if (($item.x -isnot [int] -and $item.x -isnot [long]) -or ($item.y -isnot [int] -and $item.y -isnot [long])) {
        throw '目标坐标必须为整数'
    }
    if ($item.x -lt 0 -or $item.x -ge $layout.Width() -or $item.y -lt 0 -or $item.y -ge $layout.Height()) {
        throw '目标位置超出桌面范围'
    }
    $destination = [WorkspaceDesktop.Icon]::new()
    $destination.Id = $item.id
    $destination.X = $item.x
    $destination.Y = $item.y
    $changes.Add($destination)
}
$coordinates = [Collections.Generic.HashSet[string]]::new()
foreach ($icon in $original) {
    if (!$ids.Contains($icon.Id)) { $null = $coordinates.Add("$($icon.X),$($icon.Y)") }
}
foreach ($adjustment in $changes) {
    if (!$coordinates.Add("$($adjustment.X),$($adjustment.Y)")) { throw '目标坐标已被其他图标占用' }
}

$placementError = $null
try { $layout.Set($changes.ToArray()) }
catch { $placementError = $_.Exception.Message }
$actual = @($layout.Read() | Where-Object { $ids.Contains($_.Id) })
$destinationById = [Collections.Generic.Dictionary[string, object]]::new([StringComparer]::Ordinal)
foreach ($destination in $changes) { $destinationById.Add($destination.Id, $destination) }
$mismatches = @($actual | Where-Object {
    $expectedPosition = $destinationById[$_.Id]
    $_.X -ne $expectedPosition.X -or $_.Y -ne $expectedPosition.Y
})
@{ bounds = $bounds; before = $record.before; target = $record.target
    actual = $actual; operationError = $placementError
    verified = ($null -eq $placementError -and $actual.Count -eq $changes.Count -and $mismatches.Count -eq 0) } |
    ConvertTo-Json -Depth 5
