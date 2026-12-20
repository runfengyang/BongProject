using System.Text;
using System.Text.Json;
using KillerPdf.Engine.Authoring;
using KillerPdf.Engine.Documents;
using KillerPdf.Engine.Editing;
using KillerPdf.Engine.Fonts;
using KillerPdf.Engine.Rendering;

var rpc = new EngineRpc();
await rpc.RunAsync();

internal sealed class EngineRpc
{
    private static readonly JsonSerializerOptions JsonOptions = new()
    {
        PropertyNamingPolicy = JsonNamingPolicy.CamelCase,
        DefaultIgnoreCondition = System.Text.Json.Serialization.JsonIgnoreCondition.WhenWritingNull
    };

    public async Task RunAsync()
    {
        string? line;
        while ((line = await Console.In.ReadLineAsync()) is not null)
        {
            if (string.IsNullOrWhiteSpace(line)) continue;
            JsonElement id = default;
            try
            {
                using JsonDocument document = JsonDocument.Parse(line);
                JsonElement root = document.RootElement;
                id = root.TryGetProperty("id", out JsonElement idElement) ? idElement.Clone() : default;
                string method = root.GetProperty("method").GetString() ?? string.Empty;
                JsonElement parameters = root.TryGetProperty("params", out JsonElement value) ? value : default;
                object result = await Dispatch(method, parameters);
                Write(new { id, result });
            }
            catch (Exception error)
            {
                Write(new { id, error = new { message = Describe(error), type = error.GetType().Name } });
            }
        }
    }

    private static void Write(object value)
    {
        Console.Out.WriteLine(JsonSerializer.Serialize(value, JsonOptions));
        Console.Out.Flush();
    }

    private static string Describe(Exception error)
    {
        var messages = new List<string>();
        for (Exception? current = error; current is not null; current = current.InnerException)
        {
            if (!string.IsNullOrWhiteSpace(current.Message) && !messages.Contains(current.Message))
                messages.Add(current.Message);
        }
        return string.Join(" / ", messages);
    }

    private static Task<object> Dispatch(string method, JsonElement parameters) => method switch
    {
        "ping" => Task.FromResult<object>(new { ok = true, time = DateTimeOffset.UtcNow }),
        "info" => Task.FromResult(Info(parameters)),
        "annotate" => Task.FromResult(Annotate(parameters)),
        "pages" => Task.FromResult(Pages(parameters)),
        "extract" => Task.FromResult(Extract(parameters)),
        "merge" => Task.FromResult(Merge(parameters)),
        "reorder" => Task.FromResult(Reorder(parameters)),
        "pageplan" => Task.FromResult(PagePlan(parameters)),
        "text.edit" => Task.FromResult(TextEdit(parameters)),
        "redact.plan" => Task.FromResult(RedactPlan(parameters)),
        "redact.apply" => Task.FromResult(RedactApply(parameters)),
        "forms.read" => Task.FromResult(FormsRead(parameters)),
        "forms.fill" => Task.FromResult(FormsFill(parameters)),
        "forms.flatten" => Task.FromResult(FormsFlatten(parameters)),
        "convert" => Task.FromResult(Convert(parameters)),
        "ocr.recognize" => Task.FromResult(OcrRecognize(parameters)),
        _ => throw new InvalidOperationException($"未知的 PDF 引擎命令：{method}")
    };

    private static object Info(JsonElement p)
    {
        string path = InputPath(p);
        PdfDocument document = Open(path, OptionalString(p, "password"));
        PdfDocumentInformation info = PdfDocumentInformation.Read(document);
        IReadOnlyList<PdfPageInformation> pages = PdfPageInformation.Read(document);
        int annotations = PdfCommentReader.ReadPageAnnotationCounts(document).Sum();
        int fields = 0;
        for (int index = 0; index < pages.Count; index++)
            fields += PdfFormWidgetReader.ReadPage(document, index).Count;
        return new
        {
            path,
            title = info.Title,
            author = info.Author,
            subject = info.Subject,
            keywords = info.Keywords,
            creator = info.Creator,
            producer = info.Producer,
            version = info.Version.ToString(),
            pageCount = info.PageCount,
            annotationCount = annotations,
            formFieldCount = fields,
            pages = pages.Select(page => new
            {
                width = page.Width,
                height = page.Height,
                left = page.Left,
                bottom = page.Bottom,
                rotation = page.Rotation,
                userUnit = page.UserUnit
            }).ToArray()
        };
    }

    private static object Annotate(JsonElement p)
    {
        string path = InputPath(p);
        string output = OutputPath(p);
        PdfDocument document = Open(path, OptionalString(p, "password"));
        var editor = new PdfIncrementalAnnotationEditor(document);
        string? author = OptionalString(p, "author");
        var metadata = string.IsNullOrWhiteSpace(author)
            ? null
            : new PdfAnnotationMetadata { Author = author, CreationDate = DateTimeOffset.Now };
        int applied = 0;
        foreach (JsonElement op in Enumerate(p, "operations"))
        {
            string type = RequiredString(op, "type").ToLowerInvariant();
            int page = RequiredInt(op, "page");
            string? contents = OptionalString(op, "contents");
            PdfRgbColor? color = Color(op);
            double opacity = OptionalDouble(op, "opacity") ?? (type == "highlight" ? 0.35 : 1);
            switch (type)
            {
                case "highlight":
                case "underline":
                case "strikeout":
                case "squiggly":
                    Rect rect = ReadRect(op);
                    ApplyMarkup(editor, type, page, rect, contents, color, opacity, metadata);
                    applied++;
                    break;
                case "ink":
                {
                    var strokes = new List<IReadOnlyList<PdfPoint>>();
                    foreach (JsonElement stroke in Enumerate(op, "strokes"))
                    {
                        var points = new List<PdfPoint>();
                        foreach (JsonElement point in stroke.EnumerateArray())
                            points.Add(new PdfPoint(Number(point, "x"), Number(point, "y")));
                        if (points.Count >= 2) strokes.Add(points);
                    }
                    if (strokes.Count == 0) throw new InvalidOperationException("墨迹至少需要一个含两个点的笔画。");
                    editor.AddInk(page, strokes, color, OptionalDouble(op, "width") ?? 2, opacity, contents, metadata);
                    applied++;
                    break;
                }
                case "note":
                    editor.AddTextNote(page, RequiredDouble(op, "x"), RequiredDouble(op, "y"),
                        contents ?? string.Empty, color, OptionalBool(op, "open") ?? false, 24, metadata);
                    applied++;
                    break;
                case "freetext":
                {
                    Rect textRect = ReadRect(op);
                    TrueTypeFont font = LoadFont(OptionalString(op, "fontPath"));
                    editor.AddFreeText(page, textRect.X, textRect.Y, textRect.Width, textRect.Height,
                        contents ?? string.Empty, font, OptionalDouble(op, "fontSize") ?? 12,
                        color, Color(op, "fillColor"), Color(op, "borderColor"),
                        OptionalDouble(op, "borderWidth") ?? 1, opacity, metadata);
                    applied++;
                    break;
                }
                default:
                    throw new InvalidOperationException($"不支持的标注类型：{type}");
            }
        }
        if (applied == 0) throw new InvalidOperationException("没有需要写入的标注。");
        byte[] bytes = editor.Build();
        Verify(bytes, PdfDocumentInformation.Read(document).PageCount);
        WriteAtomic(output, bytes);
        return new { output, bytes = bytes.Length, applied };
    }

    private static void ApplyMarkup(PdfIncrementalAnnotationEditor editor, string type, int page,
        Rect rect, string? contents, PdfRgbColor? color, double opacity, PdfAnnotationMetadata? metadata)
    {
        switch (type)
        {
            case "highlight":
                editor.AddHighlight(page, rect.X, rect.Y, rect.Width, rect.Height, contents, color, opacity, metadata);
                break;
            case "underline":
                editor.AddUnderline(page, rect.X, rect.Y, rect.Width, rect.Height, contents, color, opacity, metadata);
                break;
            case "strikeout":
                editor.AddStrikeOut(page, rect.X, rect.Y, rect.Width, rect.Height, contents, color, opacity, metadata);
                break;
            case "squiggly":
                editor.AddSquiggly(page, rect.X, rect.Y, rect.Width, rect.Height, contents, color, opacity, metadata);
                break;
        }
    }

    private static object Pages(JsonElement p)
    {
        string path = InputPath(p);
        string output = OutputPath(p);
        PdfDocument document = Open(path, OptionalString(p, "password"));
        var editor = new PdfIncrementalPageEditor(document);
        int applied = 0;
        foreach (JsonElement op in Enumerate(p, "operations"))
        {
            string type = RequiredString(op, "type").ToLowerInvariant();
            switch (type)
            {
                case "rotate":
                    editor.SetRotation(RequiredInt(op, "page"), RequiredInt(op, "degrees"));
                    break;
                case "delete":
                    editor.RemovePage(RequiredInt(op, "page"));
                    break;
                case "move":
                    editor.MovePage(RequiredInt(op, "from"), RequiredInt(op, "to"));
                    break;
                case "insertblank":
                    editor.InsertBlankPage(RequiredInt(op, "index"),
                        OptionalDouble(op, "width") ?? 612, OptionalDouble(op, "height") ?? 792);
                    break;
                case "crop":
                {
                    Rect rect = ReadRect(op);
                    editor.SetCropBox(RequiredInt(op, "page"), rect.X, rect.Y, rect.Width, rect.Height);
                    break;
                }
                default:
                    throw new InvalidOperationException($"不支持的页面操作：{type}");
            }
            applied++;
        }
        if (applied == 0) throw new InvalidOperationException("没有需要执行的页面操作。");
        byte[] bytes = editor.Build();
        int pageCount = Verify(bytes);
        WriteAtomic(output, bytes);
        return new { output, bytes = bytes.Length, pageCount, applied };
    }

    private static object Extract(JsonElement p)
    {
        string path = InputPath(p);
        string output = OutputPath(p);
        PdfDocument document = Open(path, OptionalString(p, "password"));
        int[] pages = IntArray(p, "pages");
        if (pages.Length == 0) throw new InvalidOperationException("请选择要提取的页面。");
        byte[] bytes = PdfDocumentSplitter.Extract(document, pages, OptionalBool(p, "compact") ?? true);
        Verify(bytes);
        WriteAtomic(output, bytes);
        return new { output, bytes = bytes.Length, pages = pages.Length };
    }

    private static object Merge(JsonElement p)
    {
        JsonElement inputs = p.GetProperty("inputs");
        if (inputs.ValueKind != JsonValueKind.Array) throw new InvalidOperationException("inputs 必须是数组。");
        var documents = new List<PdfDocument>();
            foreach (JsonElement input in inputs.EnumerateArray())
            {
                string inputPath = input.ValueKind == JsonValueKind.String
                    ? input.GetString() ?? string.Empty
                    : RequiredString(input, "path");
                documents.Add(Open(inputPath, input.ValueKind == JsonValueKind.Object ? OptionalString(input, "password") : null));
            }
            if (documents.Count == 0) throw new InvalidOperationException("没有可合并的 PDF。");
            byte[] bytes;
            if (documents.Count == 1)
            {
                int count = PdfDocumentInformation.Read(documents[0]).PageCount;
                bytes = PdfDocumentSplitter.Extract(documents[0], Enumerable.Range(0, count).ToArray(), true);
            }
            else
            {
                var editor = new PdfIncrementalPageEditor(documents[0]);
                bool bookmarks = OptionalBool(p, "includeBookmarks") ?? true;
                for (int index = 1; index < documents.Count; index++)
                    editor.AddImportedDocument(documents[index], bookmarks);
                bytes = editor.Build();
            }
            Verify(bytes);
            string output = OutputPath(p);
            WriteAtomic(output, bytes);
            return new { output, bytes = bytes.Length, inputs = documents.Count };
    }

    private static object PagePlan(JsonElement p)
    {
        string path = InputPath(p);
        string output = OutputPath(p);
        PdfDocument document = Open(path, OptionalString(p, "password"));
        var editor = new PdfIncrementalPageEditor(document);
        int count = PdfDocumentInformation.Read(document).PageCount;
        int[] order = IntArray(p, "order");
        if (order.Length == 0) throw new InvalidOperationException("页面顺序为空。");
        if (order.Length > count || order.Distinct().Count() != order.Length
            || order.Any(index => index < 0 || index >= count))
            throw new InvalidOperationException("页面顺序包含重复或越界的页面。");
        var current = Enumerable.Range(0, count).ToList();
        for (int position = 0; position < order.Length; position++)
        {
            int target = order[position];
            int index = current.IndexOf(target);
            if (index < 0) throw new InvalidOperationException("页面顺序无效。");
            if (index != position)
            {
                editor.MovePage(index, position);
                current.RemoveAt(index);
                current.Insert(position, target);
            }
        }
        for (int index = count - 1; index >= order.Length; index--) editor.RemovePage(index);
        if (p.TryGetProperty("rotations", out JsonElement rotations) && rotations.ValueKind == JsonValueKind.Array)
        {
            foreach (JsonElement rotation in rotations.EnumerateArray())
            {
                int original = RequiredInt(rotation, "page");
                int finalIndex = Array.IndexOf(order, original);
                if (finalIndex < 0) continue;
                editor.SetRotation(finalIndex, RequiredInt(rotation, "degrees"));
            }
        }
        byte[] bytes = editor.Build();
        Verify(bytes);
        WriteAtomic(output, bytes);
        return new { output, bytes = bytes.Length, pageCount = order.Length };
    }

    private static object Reorder(JsonElement p)
    {
        string path = InputPath(p);
        string output = OutputPath(p);
        PdfDocument document = Open(path, OptionalString(p, "password"));
        int[] order = IntArray(p, "order");
        if (order.Length == 0) throw new InvalidOperationException("页面顺序为空。");
        byte[] bytes = PdfDocumentSplitter.Extract(document, order, OptionalBool(p, "compact") ?? true);
        Verify(bytes);
        WriteAtomic(output, bytes);
        return new { output, bytes = bytes.Length, pages = order.Length };
    }

    private static object TextEdit(JsonElement p)
    {
        string path = InputPath(p);
        string output = OutputPath(p);
        PdfDocument document = Open(path, OptionalString(p, "password"));
        int page = RequiredInt(p, "page");
        PdfContentBounds bounds = ReadBounds(p.GetProperty("region"));
        string text = RequiredString(p, "text");
        var edit = new PdfTextLineEdit(page, bounds, text)
        {
            FontSize = OptionalDouble(p, "fontSize"),
            FillColor = Color(p),
            Underline = OptionalBool(p, "underline") ?? false,
            Strike = OptionalBool(p, "strike") ?? false,
            UseSubstitute = OptionalBool(p, "useSubstitute") ?? false
        };
        edit = edit with { Substitute = LoadFont(OptionalString(p, "fontPath")) };
        PdfTextLineInspection inspection = PdfTextLineEditor.Inspect(document, page, bounds);
        if (!inspection.CanEdit) throw new InvalidOperationException($"这行文字无法改写：{inspection.Blocker}");
        PdfTextLineEditResult result = PdfTextLineEditor.Replace(document, edit);
        Verify(result.Document);
        WriteAtomic(output, result.Document);
        return new
        {
            output,
            bytes = result.Document.Length,
            font = result.Font.ToString(),
            removedGlyphs = result.RemovedGlyphs,
            inspectedFont = inspection.FontName,
            inspectedSize = inspection.FontSize
        };
    }

    private static object RedactPlan(JsonElement p)
    {
        string path = InputPath(p);
        PdfDocument document = Open(path, OptionalString(p, "password"));
        PdfRedactionRegion[] regions = ReadRedactionRegions(p);
        PdfContentRedactionPlan plan = PdfContentRedaction.Analyze(document, regions);
        return new
        {
            pages = plan.Pages.Select(page => new
            {
                page = page.PageIndex,
                method = page.Method.ToString(),
                reasons = page.RasterReasons?.ToArray() ?? System.Array.Empty<string>()
            }).ToArray(),
            rasterPages = plan.RasterPages.ToArray(),
            removesXfaForm = plan.RemovesXfaForm
        };
    }

    private static object RedactApply(JsonElement p)
    {
        string path = InputPath(p);
        string output = OutputPath(p);
        PdfDocument document = Open(path, OptionalString(p, "password"));
        PdfRedactionRegion[] regions = ReadRedactionRegions(p);
        int[] approved = OptionalIntArray(p, "approvedRasterPages") ?? System.Array.Empty<int>();
        var options = new PdfContentRedactionOptions
        {
            ApprovedRasterPages = approved,
            RasterDpi = OptionalDouble(p, "rasterDpi") ?? 200,
            ClearDocumentMetadata = OptionalBool(p, "clearMetadata") ?? true,
            AllowSignatureInvalidation = OptionalBool(p, "allowSignatureInvalidation") ?? false,
            RemoveEncryption = OptionalBool(p, "removeEncryption") ?? false
        };
        PdfContentRedactionResult result = PdfContentRedaction.Apply(document, regions, options);
        byte[] bytes = result.Document.ToArray();
        Verify(bytes);
        WriteAtomic(output, bytes);
        return new
        {
            output,
            bytes = bytes.Length,
            pages = result.Plan.Pages.Count,
            rasterPages = result.Plan.RasterPages.ToArray(),
            verification = result.Verification.ToString()
        };
    }

    private static object FormsRead(JsonElement p)
    {
        string path = InputPath(p);
        PdfDocument document = Open(path, OptionalString(p, "password"));
        int pageCount = PdfDocumentInformation.Read(document).PageCount;
        var fields = new List<object>();
        for (int page = 0; page < pageCount; page++)
        {
            foreach (PdfFormWidgetInfo widget in PdfFormWidgetReader.ReadPage(document, page))
            {
                fields.Add(new
                {
                    page,
                    name = widget.FieldName,
                    kind = widget.FieldKind.ToString().ToLowerInvariant(),
                    value = widget.Value,
                    values = widget.Values.ToArray(),
                    defaultValue = widget.DefaultValue,
                    tooltip = widget.Tooltip,
                    options = widget.Options.Select(option => new { value = option.ExportValue, label = option.DisplayValue }).ToArray(),
                    onValue = widget.OnValue,
                    left = widget.Left,
                    bottom = widget.Bottom,
                    right = widget.Right,
                    top = widget.Top,
                    readOnly = (widget.Flags & 1) != 0
                });
            }
        }
        return new { path, fields };
    }

    private static object FormsFill(JsonElement p)
    {
        string path = InputPath(p);
        string output = OutputPath(p);
        PdfDocument document = Open(path, OptionalString(p, "password"));
        var editor = new PdfIncrementalPageEditor(document);
        int applied = 0;
        foreach (JsonElement field in Enumerate(p, "fields"))
        {
            string name = RequiredString(field, "name");
            string kind = OptionalString(field, "kind")?.ToLowerInvariant() ?? "text";
            switch (kind)
            {
                case "checkbox":
                    editor.SetCheckBoxValue(name, OptionalBool(field, "checked") ?? false);
                    break;
                case "radio":
                    editor.SetRadioButtonValue(name, OptionalString(field, "value"));
                    break;
                case "choice":
                {
                    string[] values = StringArray(field, "values");
                    if (values.Length > 1) editor.SetChoiceFieldValues(name, values);
                    else editor.SetChoiceFieldValue(name, values.FirstOrDefault() ?? OptionalString(field, "value") ?? string.Empty);
                    break;
                }
                case "text":
                default:
                    editor.SetTextFieldValue(name, OptionalString(field, "value") ?? string.Empty);
                    break;
            }
            applied++;
        }
        if (applied == 0) throw new InvalidOperationException("没有需要填写的表单字段。");
        byte[] bytes = editor.Build();
        if (OptionalBool(p, "flatten") ?? false)
        {
            PdfDocument filled = PdfDocument.Open(bytes);
            bytes = PdfFormFlattener.Flatten(filled);
        }
        Verify(bytes);
        WriteAtomic(output, bytes);
        return new { output, bytes = bytes.Length, applied };
    }

    private static object FormsFlatten(JsonElement p)
    {
        string path = InputPath(p);
        string output = OutputPath(p);
        PdfDocument document = Open(path, OptionalString(p, "password"));
        byte[] bytes = PdfFormFlattener.Flatten(document);
        Verify(bytes);
        WriteAtomic(output, bytes);
        return new { output, bytes = bytes.Length };
    }

    private static object OcrRecognize(JsonElement p)
    {
        string path = InputPath(p);
        PdfDocument document = Open(path, OptionalString(p, "password"));
        string modelDirectory = Path.GetFullPath(RequiredString(p, "modelDir"));
        string languages = p.TryGetProperty("languages", out JsonElement languageElement) && languageElement.ValueKind == JsonValueKind.String
            ? languageElement.GetString() ?? "eng"
            : string.Join("+", StringArray(p, "languages").DefaultIfEmpty("eng"));
        if (!PdfOcrRecognitionModelFiles.TryCreateCatalog(modelDirectory, languages,
            out PdfOcrRecognitionModelCatalog? catalog) || catalog is null)
            throw new InvalidOperationException($"未找到引擎 OCR 模型：{modelDirectory}/{languages}.kpocr");
        PdfPageInformation[] pages = PdfPageInformation.Read(document).ToArray();
        var pageIndices = OptionalIntArray(p, "pages") ?? Enumerable.Range(0, pages.Length).ToArray();
        var recognizer = new PdfOcrPageRecognizer(document, catalog);
        var words = new List<PdfOcrWord>();
        var diagnostics = new List<string>();
        foreach (int pageIndex in pageIndices)
        {
            if (pageIndex < 0 || pageIndex >= pages.Length) throw new InvalidOperationException("OCR 页码越界。");
            PdfPageInformation page = pages[pageIndex];
            double scale = 2000d / Math.Max(page.Width, page.Height);
            int width = Math.Max(1, (int)Math.Round(page.Width * scale));
            int height = Math.Max(1, (int)Math.Round(page.Height * scale));
            PdfOcrPageRecognition recognition = recognizer.Recognize(pageIndex,
                new PdfRenderOptions(width, height), new PdfOcrOptions(languageElement.ValueKind == JsonValueKind.String
                    ? languages.Split('+', StringSplitOptions.RemoveEmptyEntries | StringSplitOptions.TrimEntries)
                    : StringArray(p, "languages")));
            words.AddRange(recognition.Review.Words);
            diagnostics.AddRange(recognition.Diagnostics);
        }
        var review = new PdfOcrReview(words);
        string text = review.ExportText(pages.Length);
        string? output = OptionalString(p, "output");
        if (!string.IsNullOrWhiteSpace(output))
        {
            TrueTypeFont font = LoadFont(OptionalString(p, "fontPath"));
            byte[] bytes = review.WriteSearchableText(document, font);
            Verify(bytes, pages.Length);
            WriteAtomic(Path.GetFullPath(output), bytes);
        }
        return new { text, words = words.Count, pages = pageIndices.Length, diagnostics = diagnostics.ToArray(), output };
    }

    private static object Convert(JsonElement p)
    {
        string path = InputPath(p);
        string output = OutputPath(p);
        PdfDocument document = Open(path, OptionalString(p, "password"));
        string format = RequiredString(p, "format").ToLowerInvariant();
        PdfStructuredExportFormat target = format switch
        {
            "text" or "txt" => PdfStructuredExportFormat.PlainText,
            "html" => PdfStructuredExportFormat.Html,
            "markdown" or "md" => PdfStructuredExportFormat.Markdown,
            "json" => PdfStructuredExportFormat.Json,
            "docx" or "word" => PdfStructuredExportFormat.WordDocument,
            "xlsx" or "excel" or "spreadsheet" => PdfStructuredExportFormat.Spreadsheet,
            "pptx" or "powerpoint" or "presentation" => PdfStructuredExportFormat.Presentation,
            "epub" => PdfStructuredExportFormat.Epub,
            _ => throw new InvalidOperationException($"不支持的导出格式：{format}")
        };
        int[]? pages = OptionalIntArray(p, "pages");
        byte[] bytes = PdfStructuredExport.Export(document, target, pages);
        WriteAtomic(output, bytes);
        return new { output, bytes = bytes.Length, format = target.ToString() };
    }

    private static PdfDocument Open(string path, string? password)
    {
        byte[] bytes = File.ReadAllBytes(path);
        if (bytes.Length == 0) throw new InvalidOperationException("PDF 文件为空。");
        return string.IsNullOrEmpty(password) ? PdfDocument.Open(bytes) : PdfDocument.Open(bytes, password);
    }

    private static int Verify(byte[] bytes, int? expectedPages = null)
    {
        PdfDocument document = PdfDocument.Open(bytes);
        int pageCount = PdfDocumentInformation.Read(document).PageCount;
        if (expectedPages.HasValue && pageCount != expectedPages.Value)
            throw new InvalidOperationException($"保存后的页数不一致：{pageCount} != {expectedPages.Value}");
        return pageCount;
    }

    private static TrueTypeFont LoadFont(string? path)
    {
        string resolved = string.IsNullOrWhiteSpace(path)
            ? Path.Combine(AppContext.BaseDirectory, "fonts", "LiberationSans-Regular.ttf")
            : Path.GetFullPath(path);
        if (!File.Exists(resolved)) throw new InvalidOperationException($"找不到字体文件：{resolved}");
        return TrueTypeFont.Load(File.ReadAllBytes(resolved));
    }

    private static void WriteAtomic(string path, byte[] bytes)
    {
        string directory = Path.GetDirectoryName(path) ?? ".";
        Directory.CreateDirectory(directory);
        string temporary = Path.Combine(directory, $".{Path.GetFileName(path)}.{Guid.NewGuid():N}.tmp");
        try
        {
            File.WriteAllBytes(temporary, bytes);
            File.Move(temporary, path, overwrite: true);
        }
        finally
        {
            if (File.Exists(temporary)) File.Delete(temporary);
        }
    }

    private static string InputPath(JsonElement p)
    {
        string path = Path.GetFullPath(RequiredString(p, "input"));
        if (!File.Exists(path)) throw new InvalidOperationException($"找不到输入文件：{path}");
        return path;
    }

    private static string OutputPath(JsonElement p)
    {
        string path = Path.GetFullPath(RequiredString(p, "output"));
        string? directory = Path.GetDirectoryName(path);
        if (string.IsNullOrWhiteSpace(directory)) throw new InvalidOperationException("输出路径无效。");
        Directory.CreateDirectory(directory);
        return path;
    }

    private static JsonElement.ArrayEnumerator Enumerate(JsonElement element, string name)
    {
        if (!element.TryGetProperty(name, out JsonElement value) || value.ValueKind != JsonValueKind.Array)
            throw new InvalidOperationException($"{name} 必须是数组。");
        return value.EnumerateArray();
    }

    private static string RequiredString(JsonElement element, string name)
    {
        if (!element.TryGetProperty(name, out JsonElement value) || value.ValueKind != JsonValueKind.String)
            throw new InvalidOperationException($"缺少字符串参数 {name}。");
        string text = value.GetString() ?? string.Empty;
        if (string.IsNullOrWhiteSpace(text)) throw new InvalidOperationException($"{name} 不能为空。");
        return text;
    }

    private static string? OptionalString(JsonElement element, string name)
    {
        if (element.ValueKind != JsonValueKind.Object || !element.TryGetProperty(name, out JsonElement value)) return null;
        return value.ValueKind == JsonValueKind.String ? value.GetString() : null;
    }

    private static int RequiredInt(JsonElement element, string name)
    {
        if (!element.TryGetProperty(name, out JsonElement value) || !value.TryGetInt32(out int result))
            throw new InvalidOperationException($"缺少整数参数 {name}。");
        return result;
    }

    private static double RequiredDouble(JsonElement element, string name)
    {
        if (!element.TryGetProperty(name, out JsonElement value) || !value.TryGetDouble(out double result))
            throw new InvalidOperationException($"缺少数字参数 {name}。");
        return result;
    }

    private static double? OptionalDouble(JsonElement element, string name)
    {
        if (element.ValueKind != JsonValueKind.Object || !element.TryGetProperty(name, out JsonElement value)) return null;
        return value.ValueKind == JsonValueKind.Number && value.TryGetDouble(out double result) ? result : null;
    }

    private static bool? OptionalBool(JsonElement element, string name)
    {
        if (element.ValueKind != JsonValueKind.Object || !element.TryGetProperty(name, out JsonElement value)) return null;
        return value.ValueKind switch
        {
            JsonValueKind.True => true,
            JsonValueKind.False => false,
            _ => null
        };
    }

    private static int[] IntArray(JsonElement element, string name) =>
        Enumerate(element, name).Select(item => item.GetInt32()).ToArray();

    private static int[]? OptionalIntArray(JsonElement element, string name)
    {
        if (element.ValueKind != JsonValueKind.Object || !element.TryGetProperty(name, out JsonElement value)
            || value.ValueKind != JsonValueKind.Array) return null;
        return value.EnumerateArray().Select(item => item.GetInt32()).ToArray();
    }

    private static string[] StringArray(JsonElement element, string name)
    {
        if (element.ValueKind != JsonValueKind.Object || !element.TryGetProperty(name, out JsonElement value)
            || value.ValueKind != JsonValueKind.Array) return System.Array.Empty<string>();
        return value.EnumerateArray().Select(item => item.GetString() ?? string.Empty).ToArray();
    }

    private static PdfRgbColor? Color(JsonElement element, string name = "color")
    {
        if (element.ValueKind != JsonValueKind.Object || !element.TryGetProperty(name, out JsonElement value)) return null;
        if (value.ValueKind == JsonValueKind.Array && value.GetArrayLength() == 3)
        {
            return new PdfRgbColor(value[0].GetDouble(), value[1].GetDouble(), value[2].GetDouble());
        }
        if (value.ValueKind == JsonValueKind.Object)
        {
            return new PdfRgbColor(
                value.TryGetProperty("r", out JsonElement r) ? r.GetDouble() : 0,
                value.TryGetProperty("g", out JsonElement g) ? g.GetDouble() : 0,
                value.TryGetProperty("b", out JsonElement b) ? b.GetDouble() : 0);
        }
        return null;
    }

    private static Rect ReadRect(JsonElement element)
    {
        if (!element.TryGetProperty("rect", out JsonElement rect)) throw new InvalidOperationException("缺少 rect 参数。");
        double x = rect.TryGetProperty("x", out JsonElement xElement) ? xElement.GetDouble() : 0;
        double y = rect.TryGetProperty("y", out JsonElement yElement) ? yElement.GetDouble() : 0;
        double width = rect.TryGetProperty("width", out JsonElement widthElement) ? widthElement.GetDouble() : 0;
        double height = rect.TryGetProperty("height", out JsonElement heightElement) ? heightElement.GetDouble() : 0;
        if (width < 0) { x += width; width = -width; }
        if (height < 0) { y += height; height = -height; }
        if (width <= 0 || height <= 0) throw new InvalidOperationException("标注区域尺寸必须大于 0。");
        return new Rect(x, y, width, height);
    }

    private static PdfContentBounds ReadBounds(JsonElement element)
    {
        double left = element.TryGetProperty("left", out JsonElement leftElement) ? leftElement.GetDouble() : 0;
        double bottom = element.TryGetProperty("bottom", out JsonElement bottomElement) ? bottomElement.GetDouble() : 0;
        double right = element.TryGetProperty("right", out JsonElement rightElement) ? rightElement.GetDouble() : 0;
        double top = element.TryGetProperty("top", out JsonElement topElement) ? topElement.GetDouble() : 0;
        if (right <= left || top <= bottom) throw new InvalidOperationException("文字区域尺寸必须大于 0。");
        return new PdfContentBounds(left, bottom, right, top);
    }

    private static PdfRedactionRegion[] ReadRedactionRegions(JsonElement p)
    {
        var regions = new List<PdfRedactionRegion>();
        foreach (JsonElement item in Enumerate(p, "regions"))
        {
            int page = RequiredInt(item, "page");
            PdfContentBounds bounds = ReadBounds(item.GetProperty("region"));
            regions.Add(new PdfRedactionRegion(page, bounds, OptionalString(item, "reason"), OptionalString(item, "overlayText")));
        }
        if (regions.Count == 0) throw new InvalidOperationException("没有需要涂黑的区域。");
        return regions.ToArray();
    }

    private static double Number(JsonElement element, string name) =>
        element.TryGetProperty(name, out JsonElement value) && value.TryGetDouble(out double result)
            ? result
            : throw new InvalidOperationException($"缺少数字参数 {name}。");

    private readonly record struct Rect(double X, double Y, double Width, double Height);
}
