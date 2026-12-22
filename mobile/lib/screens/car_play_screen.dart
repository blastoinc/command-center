import 'package:flutter/material.dart';
import '../l10n/labels.dart';
import '../models/control.dart';
import '../services/car_play_voice_controller.dart';

class CarPlayTemplateController {
  final CarPlayVoiceController voice;
  final List<AttentionItem> queue;
  CarPlayTemplateController(this.voice, List<AttentionItem> items)
      : queue = items.take(3).toList();

  List<String> get labels => [voice.t.brief, voice.t.voice, voice.t.urgent];
  Future<void> activate(int index) => voice.trigger(CarPlayTrigger.values[index], queue);
}

class CarPlayScreen extends StatefulWidget {
  final CarPlayTemplateController controller;
  const CarPlayScreen(this.controller, {super.key});

  @override
  State<CarPlayScreen> createState() => _CarPlayScreenState();
}

class _CarPlayScreenState extends State<CarPlayScreen> {
  bool urgent = false;
  @override
  Widget build(BuildContext context) {
    final c = widget.controller;
    return Scaffold(
      backgroundColor: Colors.black,
      body: SafeArea(child: Column(children: [
        if (urgent) ...[
          BackButton(color: Colors.white, onPressed: () => setState(() => urgent = false)),
          for (final item in c.queue)
            ListTile(
              textColor: Colors.white,
              title: Text(item.title, maxLines: 1),
              trailing: Text(c.voice.t.label(item.severity)),
              onTap: () => c.voice.read(item),
            ),
        ] else
          for (var i = 0; i < c.labels.length; i++)
            Expanded(child: Center(child: FilledButton(
              style: FilledButton.styleFrom(backgroundColor: Colors.white, foregroundColor: Colors.black),
              onPressed: () {
                if (i == 2 && c.queue.isNotEmpty) {
                  setState(() => urgent = true);
                } else {
                  c.activate(i);
                }
              },
              child: Text(c.labels[i]),
            ))),
      ])),
    );
  }
}
