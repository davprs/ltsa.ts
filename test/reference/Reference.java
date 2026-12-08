package lts;

import java.io.BufferedReader;
import java.io.InputStreamReader;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.Paths;
import java.util.Base64;
import java.util.Enumeration;
import lts.ltl.AssertDefinition;

/** Headless bridge to the classic LTSA distribution; stdout is a tab-delimited protocol. */
public final class Reference {
    private static final int stateLimit = Integer.getInteger("ltsa.reference.stateLimit", 100000);
    private static final int transitionLimit = Integer.getInteger("ltsa.reference.transitionLimit", 500000);
    private static final LTSOutput QUIET = new LTSOutput() {
        public void out(String message) {}
        public void outln(String message) {
            if (!message.startsWith("-- States: ")) return;
            int end = message.indexOf(' ', 11);
            if (end > 11 && Integer.parseInt(message.substring(11, end)) >= stateLimit) throw new StateLimit();
            String marker = " Transitions: ";
            int start = message.indexOf(marker) + marker.length();
            end = message.indexOf(' ', start);
            if (end > start && Integer.parseInt(message.substring(start, end)) >= transitionLimit) throw new StateLimit();
        }
        public void clearOutput() {}
    };

    private static final class StateLimit extends RuntimeException {}

    private static final class Capture implements LTSOutput {
        final StringBuilder text = new StringBuilder();
        public void out(String message) { text.append(message); }
        public void outln(String message) { QUIET.outln(message); text.append(message).append('\n'); }
        public void clearOutput() { text.setLength(0); }
    }

    public static void main(String[] args) throws Exception {
        SymbolTable.init();
        BufferedReader input = new BufferedReader(new InputStreamReader(System.in, StandardCharsets.UTF_8));
        String line;
        while ((line = input.readLine()) != null) {
            String[] request = line.split("\t", -1);
            try {
                Path file = Paths.get(request[0]).toAbsolutePath();
                String source = new String(Files.readAllBytes(file), StandardCharsets.ISO_8859_1);
                String target = request[1];
                LTSCompiler compiler = new LTSCompiler(new LTSInputString(source), QUIET, file.getParent().toString());
                CompositeState model = compiler.compile(target);
                CompactState graph;
                if (LTSCompiler.processes.containsKey(target) && !LTSCompiler.composites.containsKey(target)) {
                    ProcessSpec spec = (ProcessSpec) LTSCompiler.processes.get(target);
                    graph = new StateMachine(spec).makeCompactState();
                } else if (LTSCompiler.composites.isEmpty() && model.machines.size() == 1) {
                    graph = (CompactState) model.machines.get(0);
                } else {
                    model.compose(QUIET);
                    graph = model.composition;
                }
                String operation = request.length > 2 ? request[2] : "graph";
                if (operation.equals("minimize") || operation.equals("determinize")) {
                    model.composition = graph;
                    if (operation.equals("minimize")) model.minimise(QUIET);
                    else model.determinise(QUIET);
                    graph = model.composition;
                } else if (operation.equals("safety") || operation.equals("progress") || operation.startsWith("ltl:") || operation.startsWith("ltl-unfair:")) {
                    Capture check = new Capture();
                    model.composition = graph;
                    if (operation.equals("safety")) model.analyse(check);
                    else if (operation.equals("progress")) model.checkProgress(check);
                    else {
                        ProgressCheck.strongFairFlag = !operation.startsWith("ltl-unfair:");
                        CompositeState property = AssertDefinition.compile(QUIET, operation.substring(operation.indexOf(':') + 1));
                        if (property == null) throw new IllegalArgumentException("Unrecognized assertion: " + operation);
                        model.checkLTL(check, property);
                    }
                    System.out.println("check\t" + encoded(check.text.toString()));
                    System.out.println("done");
                    continue;
                }
                if (graph.maxStates > stateLimit || graph.ntransitions() > transitionLimit) throw new StateLimit();
                System.out.println("ok\t" + encoded(graph.name) + "\t" + graph.maxStates + "\t" + graph.endseq);
                for (int action = 1; action < graph.alphabet.length; action++) {
                    System.out.println("action\t" + encoded(graph.alphabet[action]));
                }
                for (int from = 0; from < graph.states.length; from++) {
                    EventState edges = graph.states[from];
                    if (edges == null) continue;
                    for (Enumeration list = edges.elements(); list.hasMoreElements();) {
                        EventState edge = (EventState) list.nextElement();
                        System.out.println("edge\t" + from + "\t" + encoded(graph.alphabet[edge.event]) + "\t" + edge.next);
                    }
                }
            } catch (StateLimit limit) {
                System.out.println("limit\t" + encoded("Java LTSA reached the test budget of " + stateLimit + " states or " + transitionLimit + " transitions"));
            } catch (Exception error) {
                System.out.println("error\t" + encoded(error.toString()));
                if (Boolean.getBoolean("ltsa.reference.debug")) error.printStackTrace(System.err);
            }
            System.out.println("done");
        }
    }

    private static String encoded(String value) {
        return Base64.getEncoder().encodeToString(value.getBytes(StandardCharsets.UTF_8));
    }
}
