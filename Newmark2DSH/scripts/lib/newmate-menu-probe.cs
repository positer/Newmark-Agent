using System;
using System.Collections.Generic;
using System.Drawing;
using System.IO;
using System.Reflection;
using System.Threading.Tasks;
using System.Windows.Forms;
using Microsoft.Web.WebView2.Core;
using Microsoft.Web.WebView2.WinForms;

internal static class NewMateMenuProbe {
    [STAThread]
    static int Main(string[] args) {
        PetNative.SetProcessDpiAwarenessContext(new IntPtr(-4));
        Application.EnableVisualStyles();
        var cfg = PetFiles.Json.Deserialize<PetConfig>(File.ReadAllText(args[0]));
        cfg.ownerPid = System.Diagnostics.Process.GetCurrentProcess().Id;
        var backdrop = new Form { Text = "NewMate Capsule Probe Backdrop", Bounds = new Rectangle(60, 60, 640, 480) };
        var pet = new DesktopPet(cfg, args[0]);
        Exception failure = null;
        backdrop.Shown += async delegate {
            try {
                pet.Show();
                pet.Location = new Point(480, 320);
                var flags = BindingFlags.Instance | BindingFlags.NonPublic;
                DshPetMenu menu = null;
                for (int i = 0; i < 120; i++) {
                    menu = (DshPetMenu)typeof(DesktopPet).GetField("dshMenu", flags).GetValue(pet);
                    if (menu != null && menu.Ready) break;
                    await Task.Delay(50);
                }
                if (menu == null || !menu.Ready) throw new Exception("Capsule host did not initialize");
                var web = (WebView2)typeof(DshPetMenu).GetField("web", flags).GetValue(menu);
                string singleSurface = await web.CoreWebView2.ExecuteScriptAsync(
                    "(() => { const s=getComputedStyle(document.querySelector('[data-newmate-capsule]')); return s.opacity==='1' && s.transform==='none' && !/opacity|transform|all/.test(s.transitionProperty); })()");
                if (singleSurface != "true") throw new Exception("The WebView animates a second surface inside the native capsule");

                // 1. Trigger right-click to open capsule
                Size readySize = menu.Size;
                Region readyRegion = menu.Region;
                typeof(DesktopPet).GetMethod("OnMouseUp", flags).Invoke(pet, new object[] {
                    new MouseEventArgs(MouseButtons.Right, 1, pet.Width / 2, pet.Height / 2, 0)
                });
                bool fadedIn = false;
                for (int i = 0; i < 80; i++) {
                    if (menu.Size != readySize || !Object.ReferenceEquals(menu.Region, readyRegion))
                        throw new Exception("Capsule bounds or clip changed mid-animation on the warmed document");
                    if (menu.Opacity > 0 && menu.Opacity < 0.99) fadedIn = true;
                    if (menu.Open && Math.Abs(menu.Opacity - 1.0) < 0.05) break;
                    await Task.Delay(15);
                }
                if (!fadedIn || !menu.Open || Math.Abs(menu.Opacity - 1.0) > 0.1) throw new Exception("Capsule did not animate open to Opacity=1");
                Console.WriteLine("PASS right-click fades in a single surface with stable bounds and clip");

                var navCount = 0;
                web.CoreWebView2.NavigationCompleted += delegate { navCount++; };

                string btnCount = await web.CoreWebView2.ExecuteScriptAsync("document.querySelectorAll('button').length");
                if (btnCount != "1") throw new Exception("Expected exactly 1 voice button in capsule, got " + btnCount);
                string voiceId = await web.CoreWebView2.ExecuteScriptAsync("document.querySelector('button').id");
                if (voiceId != "\"capsule-voice\"") throw new Exception("Expected #capsule-voice button, got " + voiceId);
                await web.CoreWebView2.ExecuteScriptAsync("window.newmateVoiceState('recording'); window.newmateVoiceState('idle');");
                Console.WriteLine("PASS capsule input has exactly one #capsule-voice button");

                string activeId = await web.CoreWebView2.ExecuteScriptAsync("document.activeElement && document.activeElement.id");
                if (activeId != "\"capsule-input\"") throw new Exception("Capsule input not focused: " + activeId);
                Console.WriteLine("PASS capsule textarea auto-focused on open");

                int singleHeight = menu.Height;
                // 2. Simulate Shift+Enter multiline expansion
                await web.CoreWebView2.ExecuteScriptAsync("(() => { const el = document.getElementById('capsule-input'); el.value = '第一行\\n第二行'; el.dispatchEvent(new Event('input', { bubbles: true })); el.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', shiftKey: true, bubbles: true, cancelable: true })); })()");
                await Task.Delay(180);
                if (menu.Height <= singleHeight || !menu.Open) throw new Exception("Shift+Enter did not expand capsule height cleanly (" + singleHeight + " -> " + menu.Height + ")");
                Console.WriteLine("PASS Shift+Enter keeps capsule open and expands height (" + singleHeight + " -> " + menu.Height + ")");

                // Capture dark multiline screenshot
                using (var fDark = File.Create(Path.Combine(cfg.directory, "capsule-dark.png"))) {
                    await web.CoreWebView2.CapturePreviewAsync(CoreWebView2CapturePreviewImageFormat.Png, fDark);
                }
                // Switch to light theme & capture light screenshot
                menu.SetTheme(false);
                await Task.Delay(120);
                using (var fLight = File.Create(Path.Combine(cfg.directory, "capsule-light.png"))) {
                    await web.CoreWebView2.CapturePreviewAsync(CoreWebView2CapturePreviewImageFormat.Png, fLight);
                }
                menu.SetTheme(true);
                await Task.Delay(60);

                // 3. IME composing Enter must NOT submit
                await web.CoreWebView2.ExecuteScriptAsync("(() => { const el = document.getElementById('capsule-input'); el.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', isComposing: true, bubbles: true, cancelable: true })); })()");
                await Task.Delay(80);
                string inputsFile = Path.Combine(cfg.directory, "pet-inputs.json");
                if (File.Exists(inputsFile)) throw new Exception("IME composing Enter wrongly submitted");
                Console.WriteLine("PASS IME composing Enter does not submit");

                // 4. Plain Enter submits text, writes pet-inputs.json, and plays close animation
                await web.CoreWebView2.ExecuteScriptAsync("(() => { const el = document.getElementById('capsule-input'); el.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })); })()");
                for (int i = 0; i < 40; i++) {
                    if (!menu.Visible) break;
                    await Task.Delay(25);
                }
                if (menu.Visible || !File.Exists(inputsFile)) throw new Exception("Plain Enter did not submit and close");
                var entries = PetFiles.Json.Deserialize<List<Dictionary<string, object>>>(File.ReadAllText(inputsFile));
                if (entries.Count != 1 || Convert.ToString(entries[0]["text"]) != "第一行\n第二行") {
                    throw new Exception("Unexpected pet-inputs.json payload: " + File.ReadAllText(inputsFile));
                }
                Console.WriteLine("PASS Enter submits multiline message and animates close");

                // 5. Reopen reuses cached WebView2 without reloading, and Deactivate (click outside) dismisses cleanly
                await Task.Delay(260);
                typeof(DesktopPet).GetMethod("OnMouseUp", flags).Invoke(pet, new object[] {
                    new MouseEventArgs(MouseButtons.Right, 1, pet.Width / 2, pet.Height / 2, 0)
                });
                for (int i = 0; i < 40; i++) {
                    if (menu.Open && Math.Abs(menu.Opacity - 1.0) < 0.05) break;
                    await Task.Delay(25);
                }
                if (!menu.Open || navCount != 0) throw new Exception("Reopen failed or navigated unexpectedly: open=" + menu.Open + " nav=" + navCount);
                backdrop.Activate();
                typeof(Form).GetMethod("OnDeactivate", flags).Invoke(menu, new object[] { EventArgs.Empty });
                for (int i = 0; i < 40; i++) {
                    if (!menu.Visible) break;
                    await Task.Delay(25);
                }
                if (menu.Visible) throw new Exception("Click outside (Deactivate) did not dismiss capsule");
                Console.WriteLine("PASS reopen reuses WebView2 and click-outside dismisses with animation");
            } catch (Exception ex) {
                failure = ex;
            } finally {
                pet.Dispose();
                backdrop.Close();
            }
        };
        Application.Run(backdrop);
        if (failure != null) throw failure;
        return 0;
    }
}
